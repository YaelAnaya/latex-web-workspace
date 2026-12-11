export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform ?? navigator.platform ?? '';
  return /mac|iphone|ipad/i.test(platform);
}

/** True when the platform "primary modifier" (Cmd on macOS, Ctrl elsewhere) is held. */
export function hasModKey(event: Pick<MouseEvent | KeyboardEvent, 'metaKey' | 'ctrlKey'>, mac = isMacPlatform()): boolean {
  return mac ? event.metaKey : event.ctrlKey;
}
