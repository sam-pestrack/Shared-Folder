import { Component, NgZone, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { IconComponent } from '../icon/icon.component';

/** Chrome/Android install prompt event (not in TS DOM typings). */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

type InstallPlatform = 'android' | 'ios';

const DISMISS_KEY = 'install_prompt_dismissed_at';
const DISMISS_DAYS = 7;
const SHOW_DELAY_MS = 1500;

/**
 * Mobile-only banner inviting the user to install the site as an app (PWA).
 * - Android/Chrome: uses the native install prompt (captured in index.html).
 * - iOS/Safari: no programmatic prompt exists, so it shows "Share → Add to Home Screen" steps.
 * Hidden when already installed, on desktop, or for 7 days after "Not now".
 */
@Component({
  selector: 'app-install-prompt',
  standalone: true,
  imports: [IconComponent],
  templateUrl: './install-prompt.component.html',
  styleUrl: './install-prompt.component.scss',
})
export class InstallPromptComponent implements OnInit, OnDestroy {
  private readonly zone = inject(NgZone);

  readonly visible = signal(false);
  readonly platform = signal<InstallPlatform | null>(null);

  private deferredPrompt: BeforeInstallPromptEvent | null = null;
  private showTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly onPromptReady = () => this.zone.run(() => this.captureAndroidPrompt());
  private readonly onInstalled = () => this.zone.run(() => this.hide(true));

  ngOnInit(): void {
    if (typeof window === 'undefined' || !this.isMobile() || this.isStandalone() || this.recentlyDismissed()) {
      return;
    }

    window.addEventListener('installpromptready', this.onPromptReady);
    window.addEventListener('appinstalled', this.onInstalled);

    if ((window as any).__installPromptEvent) {
      this.captureAndroidPrompt();
    } else if (this.isIos()) {
      this.scheduleShow('ios');
    }
  }

  ngOnDestroy(): void {
    window.removeEventListener('installpromptready', this.onPromptReady);
    window.removeEventListener('appinstalled', this.onInstalled);
    if (this.showTimer) clearTimeout(this.showTimer);
  }

  async install(): Promise<void> {
    const prompt = this.deferredPrompt;
    if (!prompt) return;
    this.deferredPrompt = null;
    (window as any).__installPromptEvent = null;

    try {
      await prompt.prompt();
      const { outcome } = await prompt.userChoice;
      this.hide(outcome === 'accepted');
    } catch {
      this.hide(false);
    }
  }

  dismiss(): void {
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
    } catch {
      // storage unavailable (private mode) — just hide for this session
    }
    this.hide(false);
  }

  private captureAndroidPrompt(): void {
    this.deferredPrompt = (window as any).__installPromptEvent ?? null;
    if (this.deferredPrompt) this.scheduleShow('android');
  }

  private scheduleShow(platform: InstallPlatform): void {
    this.platform.set(platform);
    if (this.showTimer) clearTimeout(this.showTimer);
    this.showTimer = setTimeout(() => this.visible.set(true), SHOW_DELAY_MS);
  }

  private hide(installed: boolean): void {
    if (installed) {
      try {
        localStorage.removeItem(DISMISS_KEY);
      } catch {
        // ignore
      }
    }
    this.visible.set(false);
  }

  private isMobile(): boolean {
    const touch = 'ontouchstart' in window || (navigator.maxTouchPoints ?? 0) > 0;
    return touch && window.matchMedia('(max-width: 1024px)').matches;
  }

  private isIos(): boolean {
    const ua = navigator.userAgent || '';
    // iPadOS 13+ reports itself as Macintosh; detect via touch support
    return /iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && (navigator.maxTouchPoints ?? 0) > 1);
  }

  private isStandalone(): boolean {
    return window.matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true;
  }

  private recentlyDismissed(): boolean {
    try {
      const at = Number(localStorage.getItem(DISMISS_KEY));
      return Number.isFinite(at) && at > 0 && Date.now() - at < DISMISS_DAYS * 24 * 60 * 60 * 1000;
    } catch {
      return false;
    }
  }
}
