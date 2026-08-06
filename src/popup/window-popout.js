/**
 * Standalone Pop-out Window Handler
 */

export function initWindowPopoutHandler(btnPopoutWindow) {
  if (btnPopoutWindow) {
    btnPopoutWindow.addEventListener('click', () => {
      chrome.windows.create({
        url: chrome.runtime.getURL('popup/popup.html'),
        type: 'popup',
        width: 480,
        height: 720
      });
      window.close();
    });
  }
}
