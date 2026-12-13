import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { BrowserRouter } from 'react-router-dom'

// Force external browser if opened in LINE app
if (/Line/i.test(navigator.userAgent) && !window.location.search.includes('openExternalBrowser=1')) {
  // Add query param to force external browser
  const newUrl = new URL(window.location.href);
  newUrl.searchParams.set('openExternalBrowser', '1');
  window.location.href = newUrl.toString();
}

console.log("main.jsx: Execution started");
const rootElement = document.getElementById('root');

if (!rootElement) {
  console.error("main.jsx: Root element not found!");
} else {
  try {
    console.log("main.jsx: Initializing React Root");
    // Show a temporary indicator in case React fails
    rootElement.innerHTML = '<div style="padding:20px; color:#666;">アプリを起動しています...</div>';
    
    createRoot(rootElement).render(
      <StrictMode>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </StrictMode>,
    );
    console.log("main.jsx: React render called successfully");
  } catch (error) {
    console.error("main.jsx: Critical render error:", error);
    rootElement.innerHTML = '<div style="padding:20px; color:red;">エラーが発生しました: ' + error.message + '</div>';
  }
}

// Service Worker の自動更新検知と最新版への自動切替
if ('serviceWorker' in navigator) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let isReloading = false;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !isReloading) {
      isReloading = true;
      window.location.reload();
    }
  });

  // アプリへ戻った（フォアグラウンド復帰）際に更新を確認する
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      navigator.serviceWorker.getRegistration().then((reg) => {
        if (reg) reg.update().catch(() => {});
      });
    }
  });
}
