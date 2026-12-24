export const root = globalThis.document?.getElementById("root");

/** True while the build makes a public page into HTML, and in a browser that got such a page. */
export const isPrebuilt = !root || root.hasChildNodes();
