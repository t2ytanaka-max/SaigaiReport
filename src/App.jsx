import React, { useEffect } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import ReportForm from './pages/ReportForm';
import ReportHistory from './pages/ReportHistory';

import PushNotificationManager from './components/PushNotificationManager';

import AuthGate from './components/AuthGate';
import { syncOutboxReports } from './lib/sync';

function App() {
  // オンライン復帰時およびアプリ再表示時に未送信の災害報告を自動再送する
  useEffect(() => {
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      syncOutboxReports();
    }

    const handleOnline = () => {
      syncOutboxReports();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        syncOutboxReports();
      }
    };

    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  return (
    <>
      <AuthGate>
        <PushNotificationManager />
        <Routes>
          <Route path="/" element={<ReportHistory />} />
          <Route path="/report" element={<ReportForm />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AuthGate>
    </>
  );
}

export default App;
