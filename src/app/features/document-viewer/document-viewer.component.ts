import { Component, OnInit, OnDestroy, HostListener, computed, inject, signal, ChangeDetectorRef } from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { HttpErrorResponse } from '@angular/common/http';
import JSZip from 'jszip';
import { FileService } from '../../core/services/file.service';
import { AuthService } from '../../core/services/auth.service';
import { FileItem } from '../../core/models/file-item.model';
import { FileIconComponent } from '../../shared/components/file-icon/file-icon.component';
import { StatusBadgeComponent } from '../../shared/components/status-badge/status-badge.component';
import { IconComponent } from '../../shared/components/icon/icon.component';
import { FileSizePipe } from '../../shared/pipes/file-size.pipe';

/** Max canvas area in pixels; iOS Safari fails to draw larger canvases. */
const MAX_CANVAS_PIXELS = 16_000_000;

/** Largest single ZIP entry we will decompress in the browser (guards against zip bombs / OOM on phones). */
const MAX_ZIP_ENTRY_PREVIEW_BYTES = 50 * 1024 * 1024;

export interface FolderFileItem {
  name: string;
  relativePath: string;
  size: number;
  type: string;
  extension: string;
  zipObject: JSZip.JSZipObject;
}

@Component({
  selector: 'app-document-viewer',
  standalone: true,
  imports: [
    CommonModule,
    RouterLink,
    FileIconComponent,
    StatusBadgeComponent,
    IconComponent,
    DatePipe,
    FileSizePipe,
  ],
  templateUrl: './document-viewer.component.html',
  styleUrl: './document-viewer.component.scss',
})
export class DocumentViewerComponent implements OnInit, OnDestroy {
  private readonly fileService = inject(FileService);
  private readonly authService = inject(AuthService);
  private readonly router = inject(Router);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly cdr = inject(ChangeDetectorRef);

  readonly file = signal<FileItem | null>(null);
  readonly isLoading = signal(true);
  readonly errorMessage = signal('');
  readonly blobUrl = signal<SafeResourceUrl | null>(null);

  readonly isViewer = this.authService.isViewer;
  readonly currentUser = this.authService.currentUser;
  readonly isWindowBlurred = signal(false);
  readonly isScreenshotAttempted = signal(false);
  readonly isMouseOutside = signal(false);
  readonly isTouching = signal(false);
  readonly isIdle = signal(false);
  readonly watermarkItems = Array(28).fill(0);
  /** Forensic watermark text: identifies who viewed the document and when (traces leaked screenshots). */
  readonly watermarkIdentity = computed(() => {
    const user = this.currentUser();
    const who = user ? `@${user.username}` : '';
    const when = new Date().toLocaleString('en-GB', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    return `${who} · ${when}`;
  });

  private idleTimer: any = null;
  private readonly isTouchDevice =
    typeof window !== 'undefined' && ('ontouchstart' in window || (navigator?.maxTouchPoints ?? 0) > 0);

  readonly isObscured = computed(
    () =>
      this.isViewer() &&
      !this.isTouchDevice &&   // never obscure on touch/mobile devices
      (this.isWindowBlurred() || this.isScreenshotAttempted() || (!this.isTouching() && this.isMouseOutside()))
  );

  // Keep these for template compatibility
  readonly currentPage = signal(1);
  readonly zoomLevel = signal(100);
  readonly baseFontSize = computed(() => 14 * (this.zoomLevel() / 100));
  readonly currentContent = computed(() => {
    const f = this.file();
    if (!f?.sampleContent?.length) return null;
    return f.sampleContent;
  });

  // Folder & ZIP state
  readonly isFolder = signal(false);
  readonly folderFiles = signal<FolderFileItem[]>([]);
  readonly folderSearch = signal('');
  readonly filteredFolderFiles = computed(() => {
    const q = this.folderSearch().toLowerCase().trim();
    const files = this.folderFiles();
    if (!q) return files;
    return files.filter((f) => f.name.toLowerCase().includes(q) || f.relativePath.toLowerCase().includes(q));
  });
  readonly activeFolderFile = signal<FolderFileItem | null>(null);
  readonly activeFileBlobUrl = signal<SafeResourceUrl | null>(null);
  readonly activeFileText = signal<string | null>(null);
  readonly activeFileType = signal<'pdf' | 'image' | 'text' | 'unsupported'>('unsupported');
  readonly isPdfCanvasMode = signal(false);
  readonly isRenderingPdf = signal(false);
  readonly isLoadingFolderFile = signal(false);

  private rawBlobUrl: string | null = null;
  private rawActiveBlobUrl: string | null = null;

  // PDF.js canvas rendering state
  private pdfDoc: any = null;
  private pageObserver: IntersectionObserver | null = null;
  private pdfRenderToken = 0;

  ngOnInit(): void {
    // File id comes from navigation state so it never appears in the URL
    const stateId = history.state?.[FileService.VIEWER_STATE_KEY];
    const id = typeof stateId === 'string' && stateId ? stateId : null;
    if (!id) {
      this.router.navigate(['/shared-files']);
      return;
    }

    // Check if the file is unlocked (viewers only; admins bypass password verification)
    if (!this.authService.isAdmin() && !this.fileService.isFileUnlocked(id)) {
      this.router.navigate(['/shared-files']);
      return;
    }

    // Metadata must be available before content renders (template and type detection depend on it)
    const cached = this.fileService.getFileById(id);
    if (cached) {
      this.file.set(cached);
      this.loadContent(id);
      return;
    }

    this.fileService.fetchFileById(id).subscribe({
      next: (fileItem) => {
        this.file.set(fileItem);
        this.loadContent(id);
      },
      error: () => {
        this.isLoading.set(false);
        this.errorMessage.set('File not found.');
        this.router.navigate(['/shared-files']);
      },
    });
  }

  @HostListener('document:visibilitychange')
  onVisibilityChange(): void {
    if (this.isViewer()) {
      const hidden = document.visibilityState === 'hidden';
      this.isWindowBlurred.set(hidden);
      this.cdr.detectChanges();
    }
  }

  @HostListener('window:blur')
  onWindowBlur(): void {
    if (this.isViewer()) {
      this.isWindowBlurred.set(true);
      this.cdr.detectChanges();
    }
  }

  @HostListener('window:focus')
  onWindowFocus(): void {
    if (this.isViewer()) {
      this.isWindowBlurred.set(false);
      this.cdr.detectChanges();
    }
  }

  @HostListener('document:mouseleave')
  onDocumentMouseLeave(): void {
    if (this.isTouchDevice || this.isTouching()) return;
    if (this.isViewer()) {
      this.isMouseOutside.set(true);
      this.cdr.detectChanges();
    }
  }

  @HostListener('document:mouseenter')
  onDocumentMouseEnter(): void {
    if (this.isViewer()) {
      this.isMouseOutside.set(false);
      this.cdr.detectChanges();
    }
  }

  @HostListener('document:touchstart')
  onDocumentTouchStart(): void {
    if (this.isViewer()) {
      this.isTouching.set(true);
      this.isMouseOutside.set(false);
      this.cdr.detectChanges();
    }
  }

  @HostListener('document:touchmove')
  onDocumentTouchMove(): void {
    if (this.isViewer()) {
      this.isTouching.set(true);
      this.isMouseOutside.set(false);
      this.cdr.detectChanges();
    }
  }

  @HostListener('document:touchend')
  onDocumentTouchEnd(): void {
    if (this.isViewer()) {
      this.isTouching.set(false);
      this.isMouseOutside.set(false);
      this.cdr.detectChanges();
    }
  }

  onMouseLeaveArea(): void {
    if (this.isTouchDevice || this.isTouching()) return;
    if (this.isViewer()) {
      this.isMouseOutside.set(true);
      this.cdr.detectChanges();
    }
  }

  onMouseEnterArea(): void {
    if (this.isViewer()) {
      this.isMouseOutside.set(false);
      this.cdr.detectChanges();
    }
  }

  onTouchStartArea(): void {
    if (this.isViewer()) {
      this.isTouching.set(true);
      this.isMouseOutside.set(false);
      this.cdr.detectChanges();
    }
  }

  onTouchMoveArea(): void {
    if (this.isViewer()) {
      this.isTouching.set(true);
      this.isMouseOutside.set(false);
      this.cdr.detectChanges();
    }
  }

  onTouchEndArea(): void {
    if (this.isViewer()) {
      this.isTouching.set(false);
      this.isMouseOutside.set(false);
      this.cdr.detectChanges();
    }
  }

  onMouseMoveArea(): void {
    if (this.isViewer() && this.isMouseOutside()) {
      this.isMouseOutside.set(false);
      this.cdr.detectChanges();
    }
  }

  resetIdleTimer(): void {
    clearTimeout(this.idleTimer);
    if (this.isIdle()) {
      this.isIdle.set(false);
      this.cdr.detectChanges();
    }
  }

  @HostListener('window:keyup', ['$event'])
  onKeyUp(event: KeyboardEvent): void {
    if (event.key === 'PrintScreen') {
      this.handleScreenshotAttempt();
    }
  }

  @HostListener('window:keydown', ['$event'])
  onKeyDown(event: KeyboardEvent): void {
    // Intercept PrintScreen
    if (event.key === 'PrintScreen') {
      event.preventDefault();
      event.stopPropagation();
      this.handleScreenshotAttempt();
      return;
    }

    // Prevent Ctrl+S (Save), Ctrl+P (Print), Ctrl+C (Copy), Ctrl+Shift+S (Snipping)
    if ((event.ctrlKey || event.metaKey) && ['s', 'p', 'c', 'S', 'P', 'C'].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  private handleScreenshotAttempt(): void {
    if (!this.isViewer()) return;

    // Immediately overwrite clipboard buffer to wipe any screen grab
    try {
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText('Protected document: Screen captures are prohibited.');
      }
    } catch {
      // Ignore clipboard permission issues if any
    }

    this.isScreenshotAttempted.set(true);
    this.cdr.detectChanges();
    setTimeout(() => {
      this.isScreenshotAttempted.set(false);
      this.cdr.detectChanges();
    }, 3000);
  }

  private loadContent(id: string): void {
    this.isLoading.set(true);
    this.errorMessage.set('');

    this.fileService.downloadFileContent(id).subscribe({
      next: async (blob) => {
        // Check if file is a ZIP or folder archive
        const currentFile = this.file();
        const isZip =
          currentFile?.type === 'ZIP' ||
          (currentFile?.name && currentFile.name.toLowerCase().endsWith('.zip')) ||
          blob.type.includes('zip');

        if (isZip) {
          try {
            const zip = await JSZip.loadAsync(blob);
            const entries: FolderFileItem[] = [];
            zip.forEach((relativePath, fileObj) => {
              if (!fileObj.dir) {
                const name = relativePath.split('/').pop() || relativePath;
                if (!relativePath.includes('__MACOSX') && !name.startsWith('.')) {
                  const ext = name.split('.').pop()?.toLowerCase() || '';
                  entries.push({
                    name,
                    relativePath,
                    // JSZip has no public size API; _data is internal, so guard for its absence
                    size: Number((fileObj as any)._data?.uncompressedSize) || 0,
                    type: this.guessExtensionType(ext),
                    extension: ext.toUpperCase(),
                    zipObject: fileObj,
                  });
                }
              }
            });
            this.folderFiles.set(entries);
            this.isFolder.set(true);
            this.isLoading.set(false);
            this.cdr.detectChanges();
            return;
          } catch (zipErr) {
            console.warn('Could not parse as ZIP archive; rendering as standard file', zipErr);
          }
        }

        this.isLoading.set(false);
        const url = URL.createObjectURL(blob);
        this.rawBlobUrl = url;

        // If on mobile/touch device and file is PDF, use PDF.js canvas rendering
        const isPdf = currentFile?.type === 'PDF' || blob.type.includes('pdf') || currentFile?.name?.toLowerCase().endsWith('.pdf');
        if (this.isTouchDevice && isPdf) {
          this.renderPdfViaCanvas(blob, 'main');
          return;
        }

        // Suppress browser PDF toolbar, download, save, and print actions while fitting to horizontal page width
        const viewerUrl = `${url}#toolbar=0&navpanes=0&scrollbar=1&view=FitH&zoom=page-width`;
        this.blobUrl.set(this.sanitizer.bypassSecurityTrustResourceUrl(viewerUrl));
        this.cdr.detectChanges();
      },
      error: (err: HttpErrorResponse) => {
        this.isLoading.set(false);
        if (err.status === 403) {
          // Token expired or rejected — forget it so the password prompt shows again
          this.fileService.lockFile(id);
          this.errorMessage.set('Your access session for this file has expired. Please go back and enter the file password again.');
        } else if (err.status === 404) {
          this.errorMessage.set('File not found.');
        } else if (err.status === 0) {
          this.errorMessage.set('Cannot connect to server.');
        } else {
          this.errorMessage.set('Failed to load file content.');
        }
      },
    });
  }

  async openFolderFile(item: FolderFileItem): Promise<void> {
    this.isLoadingFolderFile.set(true);
    // Reset any previous PDF canvas so non-PDF files inside the folder can display
    this.clearPdfCanvas();
    this.activeFolderFile.set(item);
    if (this.rawActiveBlobUrl) {
      URL.revokeObjectURL(this.rawActiveBlobUrl);
      this.rawActiveBlobUrl = null;
    }
    this.activeFileBlobUrl.set(null);
    this.activeFileText.set(null);

    const ext = item.extension.toLowerCase();
    try {
      if (item.size > MAX_ZIP_ENTRY_PREVIEW_BYTES) {
        // Too large to decompress safely in the browser
        this.activeFileType.set('unsupported');
      } else if (ext === 'pdf') {
        const fileBlob = await item.zipObject.async('blob');
        const pdfBlob = new Blob([fileBlob], { type: 'application/pdf' });

        if (this.isTouchDevice) {
          this.activeFileType.set('pdf');
          this.renderPdfViaCanvas(pdfBlob, 'folder');
          return;
        }

        const url = URL.createObjectURL(pdfBlob);
        this.rawActiveBlobUrl = url;

        this.activeFileBlobUrl.set(
          this.sanitizer.bypassSecurityTrustResourceUrl(`${url}#toolbar=0&navpanes=0&scrollbar=1&view=FitH&zoom=page-width`)
        );
        this.activeFileType.set('pdf');
      } else if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'].includes(ext)) {
        const mime = ext === 'svg' ? 'image/svg+xml' : `image/${ext === 'jpg' ? 'jpeg' : ext}`;
        const fileBlob = await item.zipObject.async('blob');
        const imgBlob = new Blob([fileBlob], { type: mime });
        const url = URL.createObjectURL(imgBlob);
        this.rawActiveBlobUrl = url;
        this.activeFileBlobUrl.set(this.sanitizer.bypassSecurityTrustResourceUrl(url));
        this.activeFileType.set('image');
      } else if (['txt', 'csv', 'json', 'log', 'md', 'xml', 'html'].includes(ext)) {
        const text = await item.zipObject.async('text');
        this.activeFileText.set(text);
        this.activeFileType.set('text');
      } else {
        this.activeFileType.set('unsupported');
      }
    } catch (err) {
      console.error('Failed to unpack folder file', err);
    } finally {
      this.isLoadingFolderFile.set(false);
      this.resetIdleTimer();
      this.cdr.detectChanges();
    }
  }

  /**
   * Renders a PDF into canvases with PDF.js (used on touch devices, where
   * browsers can't display a blob PDF inside an iframe).
   * Pages are rendered lazily as they scroll into view to keep memory low on phones.
   */
  async renderPdfViaCanvas(blob: Blob, target: 'main' | 'folder' = 'main'): Promise<void> {
    this.clearPdfCanvas();
    const token = this.pdfRenderToken;

    this.isPdfCanvasMode.set(true);
    this.isRenderingPdf.set(true);
    // Synchronously mount the canvas container before querying it
    this.cdr.detectChanges();

    try {
      const pdfjs = (window as any).pdfjsLib;
      if (!pdfjs) {
        throw new Error('PDF.js is not loaded');
      }

      const container = document.getElementById('pdf-canvas-container');
      if (!container) {
        throw new Error('PDF canvas container element not found in DOM');
      }

      const pdf = await pdfjs.getDocument({
        data: await blob.arrayBuffer(),
        cMapUrl: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/cmaps/',
        cMapPacked: true,
      }).promise;

      // A newer render (or destroy) started while loading — drop this one
      if (token !== this.pdfRenderToken) {
        pdf.destroy();
        return;
      }
      this.pdfDoc = pdf;

      const cssWidth = container.clientWidth || window.innerWidth - 32;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      const renderPage = async (canvas: HTMLCanvasElement, pageNum: number) => {
        if (token !== this.pdfRenderToken) return;
        const page = await pdf.getPage(pageNum);
        const base = page.getViewport({ scale: 1 });
        let scale = (cssWidth * dpr) / base.width;
        // iOS Safari refuses canvases above ~16.7M pixels
        if (base.width * base.height * scale * scale > MAX_CANVAS_PIXELS) {
          scale = Math.sqrt(MAX_CANVAS_PIXELS / (base.width * base.height));
        }
        const viewport = page.getViewport({ scale });
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      };

      this.pageObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const canvas = entry.target as HTMLCanvasElement;
            this.pageObserver?.unobserve(canvas);
            renderPage(canvas, Number(canvas.dataset['page'])).catch((err) =>
              console.error(`Failed to render PDF page ${canvas.dataset['page']}`, err)
            );
          }
        },
        { rootMargin: '800px 0px' }
      );

      // Create sized placeholders for every page so scrolling/layout is stable
      for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
        const page = await pdf.getPage(pageNum);
        if (token !== this.pdfRenderToken) return;
        const base = page.getViewport({ scale: 1 });

        const canvas = document.createElement('canvas');
        canvas.className = 'pdf-page-canvas';
        canvas.dataset['page'] = String(pageNum);
        canvas.style.aspectRatio = `${base.width} / ${base.height}`;
        container.appendChild(canvas);

        if (pageNum === 1) {
          // Render first page immediately so the user sees content right away
          await renderPage(canvas, 1);
          this.isRenderingPdf.set(false);
          this.cdr.detectChanges();
        } else {
          this.pageObserver.observe(canvas);
        }
      }
    } catch (err) {
      console.error('Error rendering PDF with PDF.js, falling back to iframe:', err);
      if (token === this.pdfRenderToken) {
        this.clearPdfCanvas();
        this.fallbackToIframe(blob, target);
      }
    } finally {
      if (token === this.pdfRenderToken) {
        this.isRenderingPdf.set(false);
        this.cdr.detectChanges();
      }
    }
  }

  /** Cancels any in-progress PDF.js render and removes rendered canvases. */
  private clearPdfCanvas(): void {
    this.pdfRenderToken++;
    this.pageObserver?.disconnect();
    this.pageObserver = null;
    if (this.pdfDoc) {
      try {
        this.pdfDoc.destroy();
      } catch {
        // ignore
      }
      this.pdfDoc = null;
    }
    const container = document.getElementById('pdf-canvas-container');
    if (container) container.innerHTML = '';
    this.isPdfCanvasMode.set(false);
    this.isRenderingPdf.set(false);
  }

  private fallbackToIframe(blob: Blob, target: 'main' | 'folder' = 'main'): void {
    this.isPdfCanvasMode.set(false);
    const url = URL.createObjectURL(blob);
    const viewerUrl = this.sanitizer.bypassSecurityTrustResourceUrl(
      `${url}#toolbar=0&navpanes=0&scrollbar=1&view=FitH&zoom=page-width`
    );
    if (target === 'folder') {
      if (this.rawActiveBlobUrl) URL.revokeObjectURL(this.rawActiveBlobUrl);
      this.rawActiveBlobUrl = url;
      this.activeFileBlobUrl.set(viewerUrl);
    } else {
      if (this.rawBlobUrl) URL.revokeObjectURL(this.rawBlobUrl);
      this.rawBlobUrl = url;
      this.blobUrl.set(viewerUrl);
    }
    this.cdr.detectChanges();
  }

  closeFolderFilePreview(): void {
    this.clearPdfCanvas();
    if (this.rawActiveBlobUrl) {
      URL.revokeObjectURL(this.rawActiveBlobUrl);
      this.rawActiveBlobUrl = null;
    }
    this.activeFolderFile.set(null);
    this.activeFileBlobUrl.set(null);
    this.activeFileText.set(null);
    this.cdr.detectChanges();
  }

  onFolderSearch(event: Event): void {
    const val = (event.target as HTMLInputElement).value || '';
    this.folderSearch.set(val);
  }

  private guessExtensionType(ext: string): string {
    switch (ext.toLowerCase()) {
      case 'pdf': return 'PDF';
      case 'doc':
      case 'docx': return 'DOCX';
      case 'xls':
      case 'xlsx': return 'XLSX';
      case 'ppt':
      case 'pptx': return 'PPTX';
      case 'png':
      case 'jpg':
      case 'jpeg':
      case 'webp': return 'IMAGE';
      case 'txt':
      case 'csv':
      case 'json': return 'TXT';
      default: return ext.toUpperCase() || 'FILE';
    }
  }

  ngOnDestroy(): void {
    clearTimeout(this.idleTimer);
    this.clearPdfCanvas();
    if (this.rawBlobUrl) {
      URL.revokeObjectURL(this.rawBlobUrl);
    }
    if (this.rawActiveBlobUrl) {
      URL.revokeObjectURL(this.rawActiveBlobUrl);
    }
  }

  prevPage(): void {
    if (this.currentPage() > 1) this.currentPage.update((p) => p - 1);
  }

  nextPage(): void {
    const max = this.file()?.pageCount ?? 1;
    if (this.currentPage() < max) this.currentPage.update((p) => p + 1);
  }

  zoomIn(): void {
    if (this.zoomLevel() < 200) this.zoomLevel.update((z) => Math.min(200, z + 15));
  }

  zoomOut(): void {
    if (this.zoomLevel() > 40) this.zoomLevel.update((z) => Math.max(40, z - 15));
  }

  resetZoom(): void {
    this.zoomLevel.set(100);
  }
}
