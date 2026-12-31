export interface BackTarget {
  path: string;
  label: string;
  title: string;
}

/**
 * 校验并解析 URL query 中的 `from` 来源路径，返回对应的返回目标与语义化文案。
 * 严格限制为站内相对路径（以 `/` 开头且非 `//`），防止开放重定向。
 */
export function resolveBackTarget(
  rawFrom: unknown,
  fallback: BackTarget = { path: '/', label: '← 大厅', title: '返回观看大厅' },
): BackTarget {
  const raw = typeof rawFrom === 'string' ? rawFrom.trim() : '';
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) {
    return fallback;
  }

  const pathname = raw.split('?')[0]?.split('#')[0] ?? '/';
  if (pathname === '/' || pathname === '') {
    return { path: '/', label: '← 大厅', title: '返回观看大厅' };
  }
  if (pathname === '/admin/console' || pathname.startsWith('/admin/console/')) {
    return { path: raw, label: '← 返回控场台', title: '返回实时控场台' };
  }
  if (pathname === '/admin/rooms' || pathname.startsWith('/admin/rooms/')) {
    return { path: raw, label: '← 返回场次管理', title: '返回场次管理' };
  }
  if (pathname === '/admin/columns' || pathname.startsWith('/admin/columns/')) {
    return { path: raw, label: '← 返回专栏管理', title: '返回系列专栏管理' };
  }
  if (pathname.startsWith('/admin')) {
    return { path: raw, label: '← 返回后台', title: '返回管理后台' };
  }
  if (pathname.startsWith('/studio/')) {
    return { path: raw, label: '← 返回开播台', title: '返回直播开播台' };
  }
  if (pathname.startsWith('/column/')) {
    return { path: raw, label: '← 返回专栏', title: '返回系列专栏' };
  }
  if (pathname.startsWith('/room/')) {
    return { path: raw, label: '← 返回直播间', title: '返回直播间' };
  }
  return { path: raw, label: '← 返回', title: '返回上一页' };
}

/** 生成携带 `from` 来源参数的站内链接 */
export function withFromQuery(targetPath: string, fromPath: string): string {
  if (!fromPath || !fromPath.startsWith('/') || fromPath.startsWith('//')) {
    return targetPath;
  }
  const sep = targetPath.includes('?') ? '&' : '?';
  return `${targetPath}${sep}from=${encodeURIComponent(fromPath)}`;
}
