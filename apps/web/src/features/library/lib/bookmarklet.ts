/**
 * "Add to Pliego" bookmarklet (ADR-0009): for sites that hide the DOI from their URL and refuse
 * non-browser clients (IEEE Xplore, Scopus). It runs on the article page the user has open, reads
 * the DOI there and opens the library with `?add=`; nothing is imported until the user confirms.
 */

/** Search parameter of `/library` that opens the import dialog on a link. */
export const ADD_PARAM = 'add';

/**
 * The script, kept as source text so the build cannot rewrite it (a compiled function could lean
 * on helpers that do not exist on the article page). `T` is the address to open.
 * Order: the standard `citation_doi` meta, Dublin Core, PRISM, IEEE Xplore's page data, then the
 * first DOI in the visible text; without a DOI the page address goes instead.
 */
const SCRIPT = `(function(T){
var d=function(s){var m=typeof s=='string'&&/10\\.\\d{4,9}\\/[^\\s'"<>]+/.exec(s);return m?m[0]:''};
var q=function(n){var e=document.querySelector('meta[name="'+n+'" i]');return e&&e.getAttribute('content')};
var x=window.xplGlobal&&window.xplGlobal.document&&window.xplGlobal.document.metadata;
var f=d(q('citation_doi'))||d(q('dc.identifier'))||d(q('prism.doi'))||d(x&&x.doi)||d(document.body&&document.body.innerText);
window.open(T+encodeURIComponent(f||location.href),'_blank');
})`.replace(/\n/g, '');

/** `javascript:` URL for the bookmark, bound to the address this app is served from. */
export function bookmarkletHref(origin: string): string {
  return `javascript:${SCRIPT}(${JSON.stringify(`${origin}/library?${ADD_PARAM}=`)});void 0`;
}
