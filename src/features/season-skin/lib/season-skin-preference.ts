// 用户关闭节日皮肤的偏好存 cookie：服务端首屏与消息推导都要读到，避免先换肤再撤下
export const SEASON_SKIN_COOKIE = 'season_skin';
const DISABLED_VALUE = 'off';

// 后台与自带配色的年度报告不换肤
const EXCLUDED_PATH = /^\/admin(\/|$)|^\/recap\/|^\/u\/[^/]+\/recap(\/|$)/;

export function isSeasonSkinDisabled(cookieValue: string | undefined): boolean {
  return cookieValue === DISABLED_VALUE;
}

export function isSeasonSkinExcludedPath(pathname: string): boolean {
  return EXCLUDED_PATH.test(pathname);
}

export function writeSeasonSkinEnabled(enabled: boolean): void {
  document.cookie = `${SEASON_SKIN_COOKIE}=${enabled ? '' : DISABLED_VALUE}; Path=/; Max-Age=${enabled ? 0 : 31536000}; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
}

// 根布局拿不到当前路径，由 head 脚本在首次绘制前撤掉不换肤页面的标记
export function buildSeasonSkinInitScript(): string {
  return `if (${EXCLUDED_PATH}.test(location.pathname)) delete document.documentElement.dataset.skin;`;
}
