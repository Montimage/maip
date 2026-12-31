/**
 * In-app navigation for code outside React components (class pages, sagas).
 * App binds react-router's navigate here; before that it falls back to a full page load.
 */
let navigateFn = null;

export const bindNavigate = (fn) => { navigateFn = fn; };

export const goTo = (path) => {
  if (navigateFn) navigateFn(path);
  else window.location.assign(path);
};
