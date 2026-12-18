// Desktop browsers can deliver a trackpad pinch as Ctrl+wheel.
window.addEventListener("wheel", (event) => {
  if (event.ctrlKey && event.cancelable) event.preventDefault();
}, { passive: false });

const pageScroll = document.getElementById("page-scroll");
if (pageScroll) {
  function enableTouchLayout() {
    const top = window.scrollY;
    document.documentElement.classList.add("touch-layout");
    if (top) pageScroll.scrollTop = top;
  }
  if (navigator.maxTouchPoints > 0 || matchMedia("(any-pointer: coarse)").matches) enableTouchLayout();
  else document.addEventListener("touchstart", enableTouchLayout, { capture: true, passive: true, once: true });
}
