// Firefox's browser namespace and Chromium's MV3 APIs both return promises.
export function extensionApi() {
  return typeof browser === 'undefined' ? chrome : browser;
}

/** @param {unknown} value @returns {value is Record<string,unknown>} */
export function isRecord(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
