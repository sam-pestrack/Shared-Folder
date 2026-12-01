import JSZip from 'jszip';

export interface DocxRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  fontSizePt?: number;
  imageUrl?: string;
  isBreak?: boolean;
}

export interface DocxParagraphBlock {
  kind: 'paragraph';
  tag: 'h1' | 'h2' | 'h3' | 'p' | 'li';
  align?: 'left' | 'center' | 'right' | 'justify';
  listOrdered?: boolean;
  runs: DocxRun[];
}

export interface DocxTableCell {
  colspan: number;
  paragraphs: DocxParagraphBlock[];
}

export interface DocxTableBlock {
  kind: 'table';
  rows: DocxTableCell[][];
}

export type DocxBlock = DocxParagraphBlock | DocxTableBlock;

export interface DocxPreviewData {
  type: 'docx';
  blocks: DocxBlock[];
  objectUrls: string[];
}

export interface XlsxSheetPreview {
  name: string;
  rows: string[][];
  truncated: boolean;
}

export interface XlsxPreviewData {
  type: 'xlsx';
  sheets: XlsxSheetPreview[];
}

export interface PptxSlidePreview {
  number: number;
  paragraphs: string[];
  imageUrls: string[];
}

export interface PptxPreviewData {
  type: 'pptx';
  slides: PptxSlidePreview[];
  objectUrls: string[];
}

export type OfficePreviewData = DocxPreviewData | XlsxPreviewData | PptxPreviewData;

const MAX_XLSX_ROWS = 500;
const MAX_XLSX_COLS = 50;

function getElementsByLocalName(root: Element | Document, localName: string): Element[] {
  const result: Element[] = [];
  const walk = (node: Element) => {
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i];
      if (child.localName === localName) {
        result.push(child);
      }
      walk(child);
    }
  };
  const start = root instanceof Document ? root.documentElement : root;
  if (start) {
    walk(start);
  }
  return result;
}

function getDirectChildrenByLocalName(parent: Element, localName: string): Element[] {
  const result: Element[] = [];
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (child.localName === localName) {
      result.push(child);
    }
  }
  return result;
}

function getFirstDirectChild(parent: Element, localName: string): Element | null {
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (child.localName === localName) {
      return child;
    }
  }
  return null;
}

function getAttr(el: Element | null, localName: string): string | null {
  if (!el) return null;
  for (let i = 0; i < el.attributes.length; i++) {
    const attr = el.attributes[i];
    if (attr.localName === localName) {
      return attr.value;
    }
  }
  return null;
}

function isToggleOn(propEl: Element | null): boolean {
  if (!propEl) return false;
  const val = getAttr(propEl, 'val');
  return val !== '0' && val !== 'false' && val !== 'off';
}

function guessImageMime(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() || '';
  switch (ext) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'svg':
      return 'image/svg+xml';
    case 'bmp':
      return 'image/bmp';
    default:
      return 'image/png';
  }
}

async function loadRelationships(zip: JSZip, relsPath: string, baseDir: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const relsFile = zip.file(relsPath);
  if (!relsFile) return map;

  const xmlText = await relsFile.async('text');
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const rels = getElementsByLocalName(doc, 'Relationship');
  for (const rel of rels) {
    const id = getAttr(rel, 'Id');
    const target = getAttr(rel, 'Target');
    if (id && target && !target.startsWith('http://') && !target.startsWith('https://')) {
      const normalized = target.startsWith('/')
        ? target.slice(1)
        : target.startsWith('../')
          ? target.replace(/^(\.\.\/)+/, '')
          : `${baseDir}${target}`;
      map.set(id, normalized);
    }
  }
  return map;
}

function resolveDocxHeadingTag(pPr: Element | null): 'h1' | 'h2' | 'h3' | 'p' {
  if (!pPr) return 'p';
  const styleVal = (getAttr(getFirstDirectChild(pPr, 'pStyle'), 'val') || '').toLowerCase();
  if (styleVal === 'title' || styleVal === 'heading1' || styleVal === '1') return 'h1';
  if (styleVal === 'subtitle' || styleVal === 'heading2' || styleVal === '2') return 'h2';
  if (styleVal.startsWith('heading') || styleVal === '3') return 'h3';

  const outlineVal = getAttr(getFirstDirectChild(pPr, 'outlineLvl'), 'val');
  if (outlineVal === '0') return 'h1';
  if (outlineVal === '1') return 'h2';
  if (outlineVal === '2') return 'h3';
  return 'p';
}

function parseDocxRuns(
  container: Element,
  mediaUrls: Map<string, string>
): DocxRun[] {
  const runs: DocxRun[] = [];

  const handleRunElement = (rEl: Element) => {
    const rPr = getFirstDirectChild(rEl, 'rPr');
    const bold = isToggleOn(rPr ? getFirstDirectChild(rPr, 'b') : null);
    const italic = isToggleOn(rPr ? getFirstDirectChild(rPr, 'i') : null);
    const uEl = rPr ? getFirstDirectChild(rPr, 'u') : null;
    const underline = Boolean(uEl && getAttr(uEl, 'val') !== 'none');
    const strike = isToggleOn(rPr ? getFirstDirectChild(rPr, 'strike') : null);

    const colorVal = getAttr(rPr ? getFirstDirectChild(rPr, 'color') : null, 'val');
    const color =
      colorVal && /^[0-9a-fA-F]{6}$/.test(colorVal) && colorVal.toLowerCase() !== 'auto'
        ? `#${colorVal}`
        : undefined;

    const szVal = getAttr(rPr ? getFirstDirectChild(rPr, 'sz') : null, 'val');
    const szNum = szVal ? Number(szVal) : NaN;
    const fontSizePt = Number.isFinite(szNum) && szNum > 0 ? Math.min(36, Math.max(8, szNum / 2)) : undefined;

    for (let i = 0; i < rEl.children.length; i++) {
      const child = rEl.children[i];
      if (child.localName === 't' || child.localName === 'delText') {
        const text = child.textContent || '';
        if (text) {
          runs.push({ text, bold, italic, underline, strike, color, fontSizePt });
        }
      } else if (child.localName === 'tab') {
        runs.push({ text: '    ' });
      } else if (child.localName === 'br') {
        runs.push({ text: '', isBreak: true });
      } else if (child.localName === 'drawing' || child.localName === 'pict') {
        const blips = getElementsByLocalName(child, 'blip');
        for (const blip of blips) {
          const rId = getAttr(blip, 'embed') || getAttr(blip, 'link');
          const imgUrl = rId ? mediaUrls.get(rId) : undefined;
          if (imgUrl) {
            runs.push({ text: '', imageUrl: imgUrl });
          }
        }
        const imgDatas = getElementsByLocalName(child, 'imagedata');
        for (const imgData of imgDatas) {
          const rId = getAttr(imgData, 'id');
          const imgUrl = rId ? mediaUrls.get(rId) : undefined;
          if (imgUrl) {
            runs.push({ text: '', imageUrl: imgUrl });
          }
        }
      }
    }
  };

  for (let i = 0; i < container.children.length; i++) {
    const child = container.children[i];
    if (child.localName === 'r') {
      handleRunElement(child);
    } else if (child.localName === 'hyperlink' || child.localName === 'sdt') {
      const nestedRuns = getElementsByLocalName(child, 'r');
      for (const nr of nestedRuns) {
        handleRunElement(nr);
      }
    }
  }

  return runs;
}

function parseDocxParagraph(
  pEl: Element,
  mediaUrls: Map<string, string>,
  orderedNumIds: Set<string>
): DocxParagraphBlock {
  const pPr = getFirstDirectChild(pEl, 'pPr');
  const numPr = pPr ? getFirstDirectChild(pPr, 'numPr') : null;
  const numId = numPr ? getAttr(getFirstDirectChild(numPr, 'numId'), 'val') : null;
  const tag = numPr ? 'li' : resolveDocxHeadingTag(pPr);

  const jcVal = getAttr(pPr ? getFirstDirectChild(pPr, 'jc') : null, 'val');
  let align: DocxParagraphBlock['align'];
  if (jcVal === 'center' || jcVal === 'right' || jcVal === 'left') {
    align = jcVal;
  } else if (jcVal === 'both' || jcVal === 'distribute') {
    align = 'justify';
  }

  return {
    kind: 'paragraph',
    tag,
    align,
    listOrdered: numId ? orderedNumIds.has(numId) : false,
    runs: parseDocxRuns(pEl, mediaUrls),
  };
}

export async function parseDocxPreview(blob: Blob): Promise<DocxPreviewData> {
  const zip = await JSZip.loadAsync(blob);
  const docFile = zip.file('word/document.xml');
  if (!docFile) {
    throw new Error('Invalid DOCX archive: word/document.xml not found');
  }

  const objectUrls: string[] = [];
  const mediaUrls = new Map<string, string>();
  const rels = await loadRelationships(zip, 'word/_rels/document.xml.rels', 'word/');
  for (const [rId, targetPath] of rels.entries()) {
    if (targetPath.startsWith('word/media/') || targetPath.startsWith('media/')) {
      const normalizedPath = targetPath.startsWith('word/') ? targetPath : `word/${targetPath}`;
      const mediaFile = zip.file(normalizedPath);
      if (mediaFile) {
        const imgBytes = await mediaFile.async('blob');
        const typedBlob = new Blob([imgBytes], { type: guessImageMime(normalizedPath) });
        const url = URL.createObjectURL(typedBlob);
        objectUrls.push(url);
        mediaUrls.set(rId, url);
      }
    }
  }

  // Detect ordered vs bullet numbering IDs when numbering.xml is present
  const orderedNumIds = new Set<string>();
  const numberingFile = zip.file('word/numbering.xml');
  if (numberingFile) {
    const numXml = await numberingFile.async('text');
    const numDoc = new DOMParser().parseFromString(numXml, 'application/xml');
    const abstractOrdered = new Set<string>();
    for (const abs of getElementsByLocalName(numDoc, 'abstractNum')) {
      const absId = getAttr(abs, 'abstractNumId');
      const firstLvl = getElementsByLocalName(abs, 'lvl')[0];
      const numFmt = getAttr(firstLvl ? getFirstDirectChild(firstLvl, 'numFmt') : null, 'val');
      if (absId && numFmt && numFmt !== 'bullet') {
        abstractOrdered.add(absId);
      }
    }
    for (const num of getElementsByLocalName(numDoc, 'num')) {
      const numId = getAttr(num, 'numId');
      const absRef = getAttr(getFirstDirectChild(num, 'abstractNumId'), 'val');
      if (numId && absRef && abstractOrdered.has(absRef)) {
        orderedNumIds.add(numId);
      }
    }
  }

  const xmlText = await docFile.async('text');
  const xmlDoc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const body = getElementsByLocalName(xmlDoc, 'body')[0];
  const blocks: DocxBlock[] = [];

  if (body) {
    for (let i = 0; i < body.children.length; i++) {
      const child = body.children[i];
      if (child.localName === 'p') {
        blocks.push(parseDocxParagraph(child, mediaUrls, orderedNumIds));
      } else if (child.localName === 'tbl') {
        const rows: DocxTableCell[][] = [];
        for (const tr of getDirectChildrenByLocalName(child, 'tr')) {
          const cells: DocxTableCell[] = [];
          for (const tc of getDirectChildrenByLocalName(tr, 'tc')) {
            const tcPr = getFirstDirectChild(tc, 'tcPr');
            const spanVal = getAttr(tcPr ? getFirstDirectChild(tcPr, 'gridSpan') : null, 'val');
            const colspan = spanVal ? Math.max(1, Number(spanVal) || 1) : 1;
            const paragraphs = getDirectChildrenByLocalName(tc, 'p').map((p) =>
              parseDocxParagraph(p, mediaUrls, orderedNumIds)
            );
            cells.push({ colspan, paragraphs });
          }
          if (cells.length) rows.push(cells);
        }
        if (rows.length) {
          blocks.push({ kind: 'table', rows });
        }
      }
    }
  }

  return { type: 'docx', blocks, objectUrls };
}

function columnLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

export async function parseXlsxPreview(blob: Blob): Promise<XlsxPreviewData> {
  const zip = await JSZip.loadAsync(blob);

  // 1. Load shared strings
  const sharedStrings: string[] = [];
  const ssFile = zip.file('xl/sharedStrings.xml');
  if (ssFile) {
    const ssXml = await ssFile.async('text');
    const ssDoc = new DOMParser().parseFromString(ssXml, 'application/xml');
    for (const si of getElementsByLocalName(ssDoc, 'si')) {
      const texts = getElementsByLocalName(si, 't').map((t) => t.textContent || '');
      sharedStrings.push(texts.join(''));
    }
  }

  // 2. Map sheet names to worksheet XML paths
  const workbookFile = zip.file('xl/workbook.xml');
  const wbRels = await loadRelationships(zip, 'xl/_rels/workbook.xml.rels', 'xl/');
  const sheetEntries: Array<{ name: string; path: string }> = [];

  if (workbookFile) {
    const wbXml = await workbookFile.async('text');
    const wbDoc = new DOMParser().parseFromString(wbXml, 'application/xml');
    for (const sheet of getElementsByLocalName(wbDoc, 'sheet')) {
      const name = getAttr(sheet, 'name') || 'Sheet';
      const rId = getAttr(sheet, 'id');
      const target = rId ? wbRels.get(rId) : undefined;
      if (target) {
        const fullPath = target.startsWith('xl/') ? target : `xl/${target}`;
        sheetEntries.push({ name, path: fullPath });
      }
    }
  }

  if (sheetEntries.length === 0) {
    zip.forEach((relPath) => {
      if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(relPath)) {
        sheetEntries.push({ name: relPath.split('/').pop() || 'Sheet', path: relPath });
      }
    });
  }

  const sheets: XlsxSheetPreview[] = [];
  for (const entry of sheetEntries) {
    const sheetFile = zip.file(entry.path);
    if (!sheetFile) continue;

    const xml = await sheetFile.async('text');
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const xmlRows = getElementsByLocalName(doc, 'row');
    const truncated = xmlRows.length > MAX_XLSX_ROWS;
    const limitedRows = xmlRows.slice(0, MAX_XLSX_ROWS);

    const matrix: string[][] = [];
    let maxCols = 0;

    for (const rowEl of limitedRows) {
      const rowValues: string[] = [];
      let fallbackCol = 0;
      for (const cell of getDirectChildrenByLocalName(rowEl, 'c')) {
        const ref = getAttr(cell, 'r') || '';
        const match = /^([A-Z]+)\d+$/i.exec(ref);
        const colIdx = match ? columnLettersToIndex(match[1].toUpperCase()) : fallbackCol;
        fallbackCol = colIdx + 1;

        if (colIdx >= MAX_XLSX_COLS) continue;
        while (rowValues.length <= colIdx) rowValues.push('');

        const cellType = getAttr(cell, 't');
        let value = '';
        if (cellType === 's') {
          const idx = Number(getFirstDirectChild(cell, 'v')?.textContent ?? '-1');
          value = Number.isInteger(idx) && idx >= 0 ? (sharedStrings[idx] ?? '') : '';
        } else if (cellType === 'inlineStr') {
          value = getElementsByLocalName(cell, 't')
            .map((t) => t.textContent || '')
            .join('');
        } else if (cellType === 'b') {
          value = getFirstDirectChild(cell, 'v')?.textContent === '1' ? 'TRUE' : 'FALSE';
        } else {
          value = getFirstDirectChild(cell, 'v')?.textContent ?? '';
        }

        rowValues[colIdx] = value;
        if (rowValues.length > maxCols) maxCols = rowValues.length;
      }
      matrix.push(rowValues);
    }

    for (const row of matrix) {
      while (row.length < maxCols) row.push('');
    }

    sheets.push({ name: entry.name, rows: matrix, truncated });
  }

  return { type: 'xlsx', sheets };
}

export async function parsePptxPreview(blob: Blob): Promise<PptxPreviewData> {
  const zip = await JSZip.loadAsync(blob);
  const slidePaths: Array<{ num: number; path: string }> = [];

  zip.forEach((relPath) => {
    const match = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(relPath);
    if (match) {
      slidePaths.push({ num: Number(match[1]), path: relPath });
    }
  });
  slidePaths.sort((a, b) => a.num - b.num);

  const objectUrls: string[] = [];
  const slides: PptxSlidePreview[] = [];

  for (const s of slidePaths) {
    const slideFile = zip.file(s.path);
    if (!slideFile) continue;

    const xml = await slideFile.async('text');
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const paragraphs: string[] = [];
    for (const pEl of getElementsByLocalName(doc, 'p')) {
      const line = getElementsByLocalName(pEl, 't')
        .map((t) => t.textContent || '')
        .join('')
        .trim();
      if (line) paragraphs.push(line);
    }

    const slideFileName = s.path.split('/').pop()!;
    const rels = await loadRelationships(zip, `ppt/slides/_rels/${slideFileName}.rels`, 'ppt/slides/');
    const imageUrls: string[] = [];
    for (const target of rels.values()) {
      if (target.includes('media/')) {
        const mediaPath = target.startsWith('ppt/') ? target : `ppt/${target}`;
        const mediaFile = zip.file(mediaPath);
        if (mediaFile) {
          const imgBytes = await mediaFile.async('blob');
          const url = URL.createObjectURL(new Blob([imgBytes], { type: guessImageMime(mediaPath) }));
          objectUrls.push(url);
          imageUrls.push(url);
        }
      }
    }

    slides.push({ number: s.num, paragraphs, imageUrls });
  }

  return { type: 'pptx', slides, objectUrls };
}
