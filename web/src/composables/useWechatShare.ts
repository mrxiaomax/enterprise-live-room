import { apiRequest } from '../api/client';

export function isWechatBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /MicroMessenger/i.test(navigator.userAgent);
}

export function buildWechatOaStartUrl(roomCode: string, returnTo?: string): string {
  const params = new URLSearchParams();
  if (roomCode) params.set('room', roomCode);
  if (returnTo && returnTo.startsWith('/') && !returnTo.startsWith('//')) {
    params.set('return_to', returnTo);
  }
  return `/v1/private-content/live/auth/wechat-oa/start?${params.toString()}`;
}

interface WechatJsConfigResponse {
  enabled: boolean;
  appId?: string;
  timestamp?: number;
  nonceStr?: string;
  signature?: string;
}

interface WxJsSdk {
  config(opts: {
    debug?: boolean;
    appId: string;
    timestamp: number;
    nonceStr: string;
    signature: string;
    jsApiList: string[];
  }): void;
  ready(cb: () => void): void;
  error(cb: (res: unknown) => void): void;
  updateAppMessageShareData?(opts: {
    title: string;
    desc: string;
    link: string;
    imgUrl: string;
    success?: () => void;
  }): void;
  updateTimelineShareData?(opts: {
    title: string;
    link: string;
    imgUrl: string;
    success?: () => void;
  }): void;
}

let sdkLoadPromise: Promise<WxJsSdk | null> | null = null;

function loadWxJsSdk(): Promise<WxJsSdk | null> {
  if (typeof window === 'undefined' || !isWechatBrowser()) return Promise.resolve(null);
  const existing = (window as unknown as { wx?: WxJsSdk }).wx;
  if (existing && typeof existing.config === 'function') {
    return Promise.resolve(existing);
  }
  if (sdkLoadPromise) return sdkLoadPromise;
  sdkLoadPromise = new Promise<WxJsSdk | null>((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://res.wx.qq.com/open/js/jweixin-1.6.0.js';
    script.async = true;
    script.onload = () => {
      const wxObj = (window as unknown as { wx?: WxJsSdk }).wx;
      resolve(wxObj && typeof wxObj.config === 'function' ? wxObj : null);
    };
    script.onerror = () => resolve(null);
    document.head.appendChild(script);
  });
  return sdkLoadPromise;
}

function toAbsoluteUrl(url: string | null | undefined): string {
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  if (typeof window !== 'undefined' && url.startsWith('/')) {
    return `${window.location.origin}${url}`;
  }
  return '';
}

/**
 * 在微信内置浏览器中配置服务号 JS-SDK 转发卡片（好友/群/朋友圈）。
 * 若当前域名尚未配置在服务号「JS接口安全域名」中，会静默降级，不影响正常观看。
 */
export async function setupWechatRoomShare(options: {
  title: string;
  desc: string;
  link: string;
  imgUrl?: string | null;
}): Promise<void> {
  if (typeof window === 'undefined' || !isWechatBrowser()) return;
  try {
    const currentUrl = window.location.href.split('#')[0] ?? window.location.href;
    const [wx, cfg] = await Promise.all([
      loadWxJsSdk(),
      apiRequest<WechatJsConfigResponse>(
        `/live/auth/wechat-oa/jsconfig?url=${encodeURIComponent(currentUrl)}`,
      ).catch(() => ({ enabled: false }) as WechatJsConfigResponse),
    ]);
    if (!wx || !cfg.enabled || !cfg.appId || !cfg.timestamp || !cfg.nonceStr || !cfg.signature) {
      return;
    }
    const shareTitle = options.title.trim().slice(0, 64) || '星火企业直播间';
    const shareDesc = options.desc.trim().slice(0, 100) || '点击立即进入观看高清直播';
    const shareLink = options.link;
    const shareImg = toAbsoluteUrl(options.imgUrl) || `${window.location.origin}/favicon.svg`;

    wx.config({
      debug: false,
      appId: cfg.appId,
      timestamp: cfg.timestamp,
      nonceStr: cfg.nonceStr,
      signature: cfg.signature,
      jsApiList: ['updateAppMessageShareData', 'updateTimelineShareData'],
    });
    wx.ready(() => {
      wx.updateAppMessageShareData?.({
        title: shareTitle,
        desc: shareDesc,
        link: shareLink,
        imgUrl: shareImg,
      });
      wx.updateTimelineShareData?.({
        title: shareTitle,
        link: shareLink,
        imgUrl: shareImg,
      });
    });
  } catch {
    // 静默降级，不影响观看
  }
}
