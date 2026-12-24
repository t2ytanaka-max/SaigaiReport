import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { messaging, db_fs } from '../lib/firebase';
import { getToken, onMessage } from 'firebase/messaging';
import { collection, doc, onSnapshot, setDoc, serverTimestamp } from 'firebase/firestore';
import { BellRing, X, CheckCircle2, Volume2, Video, AlertTriangle } from 'lucide-react';
import { Button } from './ui/Button';
import { getMyDeviceId, getNotificationSettings } from '../lib/notifications';
import { registerAudioUnlockListeners, unlockAlertAudio, playAlertSound } from '../lib/alertSound';

const VAPID_KEY = "BCMDZV8NR5rK66evN_3yUP16EPBYF0oQfa-DYjuWl9ZcS_4UDMv6K2l9N0bZrLcIP67YpL2MsBRaU1MF7mqNK2g";
const LIVE_FRESH_THRESHOLD_MS = 30000;
const LIVE_FUTURE_TOLERANCE_MS = 15000;
const DEDUPE_WINDOW_MS = 15000;
const TOAST_AUTO_CLOSE_MS = 12000;

export default function PushNotificationManager() {
    const navigate = useNavigate();
    const isSupported = typeof window !== 'undefined' && 'Notification' in window && 'serviceWorker' in navigator;
    const [permission, setPermission] = useState(isSupported ? Notification.permission : 'denied');
    const [showBanner, setShowBanner] = useState(false);
    const [status, setStatus] = useState('idle'); // idle, requesting, success, error
    const [isDismissed, setIsDismissed] = useState(() => {
        try {
            return localStorage.getItem('saigai_push_banner_dismissed') === 'true';
        } catch {
            return false;
        }
    });
    const [toasts, setToasts] = useState([]);
    const myId = getMyDeviceId();

    const recentAlertMapRef = useRef(new Map());
    const toastTimersRef = useRef(new Map());
    const knownLiveIdsRef = useRef(new Set());
    const hasLiveLoadedRef = useRef(false);

    // トーストを閉じる
    const dismissToast = useCallback((toastId) => {
        setToasts((prev) => prev.filter((t) => t.id !== toastId));
        const timer = toastTimersRef.current.get(toastId);
        if (timer) {
            clearTimeout(timer);
            toastTimersRef.current.delete(toastId);
        }
    }, []);

    // 重複防止付きのフォアグラウンド通知（音＋画面上部ポップアップ）
    const triggerForegroundAlert = useCallback(({ id, type = 'report', title, body }) => {
        if (!title) return;
        const alertId = id || `${type}:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`;
        const now = Date.now();

        // 直近15秒以内の同一ID重複発火を防止
        const lastTime = recentAlertMapRef.current.get(alertId);
        if (lastTime && now - lastTime < DEDUPE_WINDOW_MS) {
            return;
        }
        recentAlertMapRef.current.set(alertId, now);

        // 古い重複チェック履歴を整理
        if (recentAlertMapRef.current.size > 50) {
            for (const [k, t] of recentAlertMapRef.current.entries()) {
                if (now - t > DEDUPE_WINDOW_MS * 2) {
                    recentAlertMapRef.current.delete(k);
                }
            }
        }

        // 通知音を再生（消音設定時はスキップ）
        const settings = getNotificationSettings();
        let audioBlocked = false;
        if (settings.enabled !== false) {
            const played = playAlertSound(type, settings.volume);
            if (!played) {
                audioBlocked = true;
            }
        }

        // スマホ等のバイブレーション
        try {
            if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
                navigator.vibrate([200, 100, 200]);
            }
        } catch {
            // 非対応端末は無視
        }

        setToasts((prev) => {
            const filtered = prev.filter((t) => t.id !== alertId);
            return [{ id: alertId, type, title, body: body || '', audioBlocked }, ...filtered].slice(0, 3);
        });

        const existingTimer = toastTimersRef.current.get(alertId);
        if (existingTimer) clearTimeout(existingTimer);
        const timer = setTimeout(() => {
            dismissToast(alertId);
        }, TOAST_AUTO_CLOSE_MS);
        toastTimersRef.current.set(alertId, timer);
    }, [dismissToast]);

    // ブラウザの音声自動再生制限を最初の操作で解除
    useEffect(() => {
        const unregister = registerAudioUnlockListeners();
        return () => {
            unregister();
            for (const timer of toastTimersRef.current.values()) {
                clearTimeout(timer);
            }
            toastTimersRef.current.clear();
        };
    }, []);

    // プッシュ通知許可チェック・トークン更新
    useEffect(() => {
        if (!isSupported) return;
        if (Notification.permission === 'granted') {
            handleRequestPermission();
        } else if (Notification.permission === 'default' && !isDismissed) {
            const timer = setTimeout(() => setShowBanner(true), 3000);
            return () => clearTimeout(timer);
        }
    }, [isSupported, isDismissed]);

    // 経路A：FCM フォアグラウンド受信
    useEffect(() => {
        if (!messaging) return;
        const unsubscribe = onMessage(messaging, (payload) => {
            const dataType = payload?.data?.type === 'live' ? 'live' : 'report';
            const alertId = payload?.data?.liveId
                ? `live:${payload.data.liveId}`
                : payload?.data?.reportId
                    ? `report:${payload.data.reportId}`
                    : undefined;
            const title = payload?.notification?.title
                || (dataType === 'live' ? '🔴LIVE配信が開始されました' : '🚨新しい災害報告が届きました');
            const body = payload?.notification?.body || '';

            triggerForegroundAlert({ id: alertId, type: dataType, title, body });
        });
        return () => unsubscribe();
    }, [triggerForegroundAlert]);

    // 経路B：ReportHistory.jsx からの新着災害報告イベント受信（PCでプッシュ通知未許可でも動作）
    useEffect(() => {
        const handleCustomAlert = (e) => {
            const detail = e?.detail;
            if (!detail) return;
            triggerForegroundAlert(detail);
        };
        window.addEventListener('saigai-foreground-alert', handleCustomAlert);
        return () => window.removeEventListener('saigai-foreground-alert', handleCustomAlert);
    }, [triggerForegroundAlert]);

    // 経路C：Firestore live_streams をリアルタイム監視して新規LIVE開始を即時通知
    useEffect(() => {
        if (!db_fs) return;
        const unsubscribe = onSnapshot(collection(db_fs, 'live_streams'), (snapshot) => {
            const now = Date.now();
            const currentIds = new Set();

            snapshot.docs.forEach((docSnap) => {
                const data = docSnap.data();
                const isFresh =
                    data?.status === 'LIVE' &&
                    typeof data?.timestamp === 'number' &&
                    now - data.timestamp > -LIVE_FUTURE_TOLERANCE_MS &&
                    now - data.timestamp < LIVE_FRESH_THRESHOLD_MS;

                if (isFresh) {
                    currentIds.add(docSnap.id);
                    if (
                        hasLiveLoadedRef.current &&
                        !knownLiveIdsRef.current.has(docSnap.id) &&
                        data?.deviceId !== myId
                    ) {
                        triggerForegroundAlert({
                            id: `live:${docSnap.id}`,
                            type: 'live',
                            title: `🔴LIVE配信開始: ${data?.corp || docSnap.id}`,
                            body: data?.memo || '現場からの生中継が開始されました',
                        });
                    }
                }
            });

            knownLiveIdsRef.current = currentIds;
            hasLiveLoadedRef.current = true;
        }, (err) => {
            console.warn('LIVE配信通知監視エラー:', err);
        });

        return () => unsubscribe();
    }, [myId, triggerForegroundAlert]);

    const handleRequestPermission = async () => {
        if (!isSupported || !messaging) return;
        setStatus('requesting');

        try {
            const currentPermission = await Notification.requestPermission();
            setPermission(currentPermission);

            if (currentPermission === 'granted') {
                const token = await getToken(messaging, {
                    vapidKey: VAPID_KEY,
                    serviceWorkerRegistration: await navigator.serviceWorker.ready
                });

                if (token) {
                    await setDoc(doc(db_fs, 'fcm_tokens', myId), {
                        token: token,
                        deviceId: myId,
                        platform: navigator.userAgent.includes('iPhone') ? 'iOS' : 'Android/Desktop',
                        updatedAt: serverTimestamp()
                    });
                    setStatus('success');
                    setShowBanner(false);
                }
            } else {
                setStatus('error');
            }
        } catch (err) {
            console.error('An error occurred while retrieving token. ', err);
            setStatus('error');
        }
    };

    const handleToastAction = (toast) => {
        const targetView = toast.type === 'live' ? 'live' : 'list';
        dismissToast(toast.id);
        navigate('/');
        setTimeout(() => {
            window.dispatchEvent(new CustomEvent('saigai-switch-view', { detail: { viewMode: targetView } }));
        }, 50);
    };

    const handleRetryAudio = (toast) => {
        unlockAlertAudio();
        const settings = getNotificationSettings();
        playAlertSound(toast.type, settings.volume);
        setToasts((prev) =>
            prev.map((t) => (t.id === toast.id ? { ...t, audioBlocked: false } : t))
        );
    };

    const shouldShowBanner = !isDismissed && (showBanner || permission === 'default');

    return (
        <>
            {/* フォアグラウンド着信ポップアップ（バナーを閉じていても常に表示） */}
            {toasts.length > 0 && (
                <div className="fixed top-16 left-1/2 -translate-x-1/2 z-[2500] w-[92%] max-w-md flex flex-col gap-2.5 pointer-events-none">
                    {toasts.map((toast) => {
                        const isLive = toast.type === 'live';
                        return (
                            <div
                                key={toast.id}
                                className={`pointer-events-auto rounded-2xl shadow-2xl border-2 p-4 text-white animate-in slide-in-from-top-4 duration-300 ${
                                    isLive
                                        ? 'bg-red-700 border-red-300'
                                        : 'bg-gray-900 border-orange-400'
                                }`}
                                role="alert"
                            >
                                <div className="flex items-start gap-3">
                                    <div
                                        className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                                            isLive ? 'bg-white/20' : 'bg-orange-500'
                                        }`}
                                    >
                                        {isLive ? (
                                            <Video size={20} className="text-white animate-pulse" />
                                        ) : (
                                            <AlertTriangle size={20} className="text-white" />
                                        )}
                                    </div>
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-1.5 mb-0.5">
                                            {isLive && (
                                                <span className="px-1.5 py-0.5 rounded bg-white text-red-700 text-[10px] font-black animate-pulse">
                                                    ● LIVE
                                                </span>
                                            )}
                                            <p className="font-black text-sm leading-tight truncate">{toast.title}</p>
                                        </div>
                                        {toast.body && (
                                            <p className="text-xs text-white/90 font-bold leading-snug line-clamp-2 whitespace-pre-wrap mt-1">
                                                {toast.body}
                                            </p>
                                        )}
                                        <div className="flex items-center gap-2 mt-2.5 flex-wrap">
                                            <button
                                                type="button"
                                                onClick={() => handleToastAction(toast)}
                                                className={`px-3 py-1.5 rounded-lg text-xs font-black shadow-sm transition-colors cursor-pointer ${
                                                    isLive
                                                        ? 'bg-white text-red-700 hover:bg-red-50'
                                                        : 'bg-orange-500 text-white hover:bg-orange-400'
                                                }`}
                                            >
                                                {isLive ? 'LIVEを見る' : 'タイムラインで確認'}
                                            </button>
                                            {toast.audioBlocked && (
                                                <button
                                                    type="button"
                                                    onClick={() => handleRetryAudio(toast)}
                                                    className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-white/15 hover:bg-white/25 text-white inline-flex items-center gap-1 border border-white/30 cursor-pointer"
                                                >
                                                    <Volume2 size={13} /> タップして音を鳴らす
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => dismissToast(toast.id)}
                                        className="text-white/75 hover:text-white p-1 shrink-0 cursor-pointer"
                                        aria-label="閉じる"
                                    >
                                        <X size={18} />
                                    </button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {/* 災害時プッシュ通知 案内バナー */}
            {shouldShowBanner && (
                <div className="fixed bottom-24 left-4 right-4 z-[100] max-w-md mx-auto animate-in slide-in-from-bottom-full duration-500">
                    <div className="bg-white rounded-3xl shadow-2xl border-2 border-blue-100 p-5 flex flex-col gap-4 overflow-hidden relative">
                        <div className="flex justify-between items-start">
                            <div className="flex gap-4">
                                <div className="w-12 h-12 bg-blue-50 rounded-2xl flex items-center justify-center shrink-0 shadow-inner">
                                    <BellRing className="text-blue-600 animate-bounce" size={24} />
                                </div>
                                <div>
                                    <h4 className="font-black text-gray-900 text-lg leading-tight mb-1">
                                        災害時プッシュ通知
                                    </h4>
                                    <p className="text-xs text-gray-500 font-bold leading-relaxed">
                                        アプリを閉じていても、現場の緊急報告やLIVE配信の開始を音と振動で知らせます。
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => {
                                    setShowBanner(false);
                                    setIsDismissed(true);
                                    localStorage.setItem('saigai_push_banner_dismissed', 'true');
                                }}
                                className="text-gray-400 p-1"
                            >
                                <X size={20} />
                            </button>
                        </div>

                        <div className="flex flex-col gap-2">
                            <Button
                                onClick={handleRequestPermission}
                                disabled={status === 'requesting'}
                                className={`w-full h-12 rounded-xl font-black transition-all ${
                                    status === 'success' ? 'bg-green-500 text-white' : 'bg-blue-600 hover:bg-blue-700 text-white shadow-lg shadow-blue-200'
                                }`}
                            >
                                {status === 'requesting' ? '設定中...' :
                                 status === 'success' ? (
                                     <span className="flex items-center gap-2"><CheckCircle2 size={18} /> 通知を有効にしました</span>
                                 ) : '通知を有効にする'}
                            </Button>

                            {navigator.userAgent.includes('iPhone') && (
                                <p className="text-[10px] text-red-500 font-black text-center bg-red-50 py-2 rounded-lg">
                                    ※iPhoneは「ホーム画面に追加」して使用する必要があります。
                                </p>
                            )}
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}
