import React, { useEffect, useState, useMemo, useRef } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '../components/ui/Button';
import { getOutbox, deleteFromOutbox } from '../lib/db';
import { db_fs } from '../lib/firebase';
import { collection, query, onSnapshot, deleteDoc, doc } from 'firebase/firestore';
import { Trash2, MapPin, List, Map as MapIcon, Plus, Edit, Image as ImageIcon, Bell, BellOff, Video, ChevronRight, Clock, Info, Printer, TableProperties, FileSpreadsheet, ChevronLeft, PanelLeftClose, PanelLeftOpen, GripVertical, LayoutDashboard, UploadCloud, Download, CheckCircle2, WifiOff, X } from 'lucide-react';
import { MapContainer, Marker, Popup, CircleMarker, useMap } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import L from 'leaflet';
import LiveView from '../components/LiveView';
import AppHeader from '../components/AppHeader';
import OfflineGsiTileLayer from '../components/OfflineGsiTileLayer';
import { setupLocalLeafletIcons, getCachedTileCount, downloadOmuraOfflineMap, downloadAreaMaxDetailMap, clearOfflineMapCache } from '../lib/offlineMap';
import { syncOutboxReports } from '../lib/sync';
import { getMyDeviceId } from '../lib/notifications';

// オフラインでも動作するようローカル同梱のLeafletピン画像を使用
setupLocalLeafletIcons(L);

// Reliable Image Component
const RemoteImage = ({ src, alt, className, onClick, ...props }) => {
    const [imgSrc, setImgSrc] = useState(src);
    const [loading, setLoading] = useState(true);
    const [retryCount, setRetryCount] = useState(0);

    useEffect(() => {
        if (!src || src.startsWith('data:') || src.startsWith('blob:')) {
            setImgSrc(src);
            setLoading(false);
            return;
        }
        setImgSrc(src);
        setLoading(true);
    }, [src]);

    const handleError = () => {
        setLoading(false);
    };

    if (!imgSrc && !loading) {
        return (
            <div className={`bg-gray-100 flex items-center justify-center text-gray-300 ${className}`} {...props}>
                <ImageIcon size={24} />
            </div>
        );
    }

    return (
        <img
            src={imgSrc || ''}
            alt={alt || ''}
            className={className || ''}
            onError={handleError}
            onClick={onClick}
            {...props}
        />
    );
};

// 位置情報未取得・報告0件時の初期表示座標（大村市役所付近）
const OMURA_CITY_CENTER = [32.9036, 129.9585];

/**
 * 現在地を取得し、青い丸印で地図上に表示するコンポーネント
 * 報告が0件の場合は取得した現在地へ地図を自動で移動する
 */
const CurrentLocationLayer = ({ hasReports }) => {
    const map = useMap();
    const [currentPos, setCurrentPos] = useState(null);
    const hasAutoCentered = useRef(false);
    const hasReportsRef = useRef(hasReports);

    useEffect(() => {
        hasReportsRef.current = hasReports;
    }, [hasReports]);

    useEffect(() => {
        let isMounted = true;
        if (typeof navigator !== 'undefined' && navigator.geolocation) {
            navigator.geolocation.getCurrentPosition(
                (pos) => {
                    if (!isMounted) return;
                    const latlng = [pos.coords.latitude, pos.coords.longitude];
                    setCurrentPos(latlng);
                    if (!hasReportsRef.current && !hasAutoCentered.current) {
                        map.setView(latlng, 15);
                        hasAutoCentered.current = true;
                    }
                },
                (err) => {
                    console.warn('現在地の取得に失敗しました:', err);
                },
                { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
            );
        }
        return () => {
            isMounted = false;
        };
    }, [map]);

    if (!currentPos) return null;

    return (
        <>
            <CircleMarker
                center={currentPos}
                radius={16}
                pathOptions={{ color: '#2563eb', fillColor: '#3b82f6', fillOpacity: 0.2, weight: 0 }}
                interactive={false}
            />
            <CircleMarker
                center={currentPos}
                radius={7}
                pathOptions={{ color: '#ffffff', fillColor: '#2563eb', fillOpacity: 1, weight: 2.5 }}
            >
                <Popup>
                    <div className="font-bold text-xs text-blue-700">現在地</div>
                </Popup>
            </CircleMarker>
        </>
    );
};

/**
 * 地図コンテナのリサイズ追従とタイムライン選択時の自動フォーカスを制御するコンポーネント
 */
const MapController = ({ resizeKey, focusLocation, markerRefs, mapInstanceRef }) => {
    const map = useMap();

    useEffect(() => {
        if (mapInstanceRef) {
            mapInstanceRef.current = map;
        }
    }, [map, mapInstanceRef]);

    useEffect(() => {
        const container = map.getContainer();
        let observer;
        if (typeof ResizeObserver !== 'undefined' && container) {
            observer = new ResizeObserver(() => {
                map.invalidateSize({ animate: false });
            });
            observer.observe(container);
        }
        return () => {
            if (observer) observer.disconnect();
        };
    }, [map]);

    useEffect(() => {
        map.invalidateSize({ animate: false });
        const timer = setTimeout(() => {
            map.invalidateSize({ animate: false });
        }, 180);
        return () => clearTimeout(timer);
    }, [map, resizeKey]);

    useEffect(() => {
        if (focusLocation && typeof focusLocation.lat === 'number' && typeof focusLocation.lng === 'number') {
            map.flyTo([focusLocation.lat, focusLocation.lng], 16, { duration: 0.6 });
            const targetMarker = markerRefs.current?.[focusLocation.id];
            if (targetMarker && typeof targetMarker.openPopup === 'function') {
                targetMarker.openPopup();
            }
        }
    }, [map, focusLocation, markerRefs]);

    return null;
};

export default function ReportHistory() {
    const [reports, setReports] = useState([]);
    const [status, setStatus] = useState('loading');
    const [viewMode, setViewMode] = useState('list');
    const [selectedImage, setSelectedImage] = useState(null);
    const [showPolicy, setShowPolicy] = useState(false);
    const [policyData, setPolicyData] = useState(null);
    const [isDesktop, setIsDesktop] = useState(() => (typeof window !== 'undefined' ? window.matchMedia('(min-width: 768px)').matches : false));
    const [timelineWidth, setTimelineWidth] = useState(() => {
        if (typeof window === 'undefined') return 36;
        const saved = Number(localStorage.getItem('saigai_pc_timeline_width'));
        return Number.isFinite(saved) && saved >= 22 && saved <= 65 ? saved : 36;
    });
    const [isTimelineOpen, setIsTimelineOpen] = useState(true);
    const [isResizing, setIsResizing] = useState(false);
    const [selectedReportId, setSelectedReportId] = useState(null);
    const [focusLocation, setFocusLocation] = useState(null);
    const [isOnline, setIsOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
    const [isSyncingOutbox, setIsSyncingOutbox] = useState(false);
    const [syncNotice, setSyncNotice] = useState('');
    const [cachedTileCount, setCachedTileCount] = useState(0);
    const [mapDownloadProgress, setMapDownloadProgress] = useState(null);
    const [mapDownloadMsg, setMapDownloadMsg] = useState('');
    const [showOfflineMapMenu, setShowOfflineMapMenu] = useState(false);
    const [downloadModeLabel, setDownloadModeLabel] = useState('');
    const currentServerDataRef = useRef([]);
    const mapInstanceRef = useRef(null);
    const mapAbortControllerRef = useRef(null);
    const splitContainerRef = useRef(null);
    const markerRefs = useRef({});
    const previousReportIds = useRef(new Set());
    const isFirstLoad = useRef(true);
    const hasServerLoadedRef = useRef(false);

    // 画面幅がパソコンサイズ（768px以上）かをリアルタイムに監視
    useEffect(() => {
        if (typeof window === 'undefined') return;
        const mql = window.matchMedia('(min-width: 768px)');
        const handleChange = (e) => setIsDesktop(e.matches);
        setIsDesktop(mql.matches);
        mql.addEventListener('change', handleChange);
        return () => mql.removeEventListener('change', handleChange);
    }, []);

    // 境界線のマウスドラッグによるタイムライン幅調整
    const handleResizeStart = (e) => {
        e.preventDefault();
        setIsResizing(true);
    };

    useEffect(() => {
        if (!isResizing) return;
        const prevUserSelect = document.body.style.userSelect;
        const prevCursor = document.body.style.cursor;
        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'col-resize';

        const handlePointerMove = (e) => {
            if (!splitContainerRef.current) return;
            const rect = splitContainerRef.current.getBoundingClientRect();
            if (rect.width <= 0) return;
            const pct = ((e.clientX - rect.left) / rect.width) * 100;
            const clamped = Math.min(65, Math.max(22, pct));
            setTimelineWidth(clamped);
            localStorage.setItem('saigai_pc_timeline_width', String(Math.round(clamped * 10) / 10));
        };

        const handlePointerUp = () => {
            setIsResizing(false);
        };

        window.addEventListener('pointermove', handlePointerMove);
        window.addEventListener('pointerup', handlePointerUp);
        return () => {
            window.removeEventListener('pointermove', handlePointerMove);
            window.removeEventListener('pointerup', handlePointerUp);
            document.body.style.userSelect = prevUserSelect;
            document.body.style.cursor = prevCursor;
        };
    }, [isResizing]);

    const refreshData = async (serverData = []) => {
        try {
            const rawLocalData = await getOutbox();
            
            // Cleanup: Delete any local items that are already marked as 'synced'
            // This prevents old leftovers from interfering with the server truth.
            const syncedIds = rawLocalData.filter(item => item.status === 'synced').map(item => item.id);
            if (syncedIds.length > 0) {
                console.log("Cleaning up synced local items:", syncedIds);
                await Promise.all(syncedIds.map(id => deleteFromOutbox(id)));
            }

            // Only show 'pending' items from local outbox
            const localData = rawLocalData.filter(item => item.status !== 'synced');

            const mergedMap = new Map();
            // Merge strategy: Local data (pending) overwrites server data ONLY if they have the same ID
            // BUT, once synced, the item is deleted from local, so server data wins.
            serverData.forEach(item => {
                mergedMap.set(item.id, item);
            });
            localData.forEach(item => {
                mergedMap.set(item.id, { ...item, source: 'local' });
            });

            const mergedList = Array.from(mergedMap.values());
            const sorted = mergedList.sort((a, b) => {
                const dateA = a?.data?.reportDate ? new Date(a.data.reportDate).getTime() : 0;
                const dateB = b?.data?.reportDate ? new Date(b.data.reportDate).getTime() : 0;
                return dateB - dateA;
            });

            detectChangesAndNotify(sorted);
            setReports(sorted);
            setStatus('success');
        } catch (err) {
            console.error("Refresh failed:", err);
            if (serverData.length > 0) setReports(serverData);
            setStatus('success');
        }
    };

    // Initial Load & Real-time Subscription
    useEffect(() => {
        setStatus('loading');
        let currentServerData = [];
        // オフライン環境でも端末内の未送信データを即時表示する
        refreshData(currentServerDataRef.current);
        getCachedTileCount().then(setCachedTileCount);

        const handleOnlineStatus = () => {
            setIsOnline(typeof navigator !== 'undefined' ? navigator.onLine : true);
        };

        const handleOutboxUpdated = (e) => {
            refreshData(currentServerDataRef.current);
            const syncedCount = e?.detail?.synced || 0;
            if (syncedCount > 0) {
                setSyncNotice(`未送信の報告 ${syncedCount}件 をサーバーへ自動送信しました。`);
                setTimeout(() => setSyncNotice(''), 5000);
            }
        };

        const handleSwitchView = (e) => {
            const nextView = e?.detail?.viewMode;
            if (nextView && ['list', 'map', 'live', 'table'].includes(nextView)) {
                setViewMode(nextView);
            }
        };

        window.addEventListener('online', handleOnlineStatus);
        window.addEventListener('offline', handleOnlineStatus);
        window.addEventListener('saigai-outbox-updated', handleOutboxUpdated);
        window.addEventListener('saigai-switch-view', handleSwitchView);

        if (typeof navigator !== 'undefined' && navigator.onLine) {
            syncOutboxReports();
        }

        const myDeviceId = getMyDeviceId();

        try {
            const q = query(collection(db_fs, "reports"));
            const unsubscribe = onSnapshot(q, (snapshot) => {
                currentServerData = snapshot.docs.map(doc => ({
                    id: doc.id,
                    data: doc.data(),
                    source: 'server'
                }));

                // 初回ロード以降の他端末からの新着報告を検知し、音＋ポップアップ通知を発火する
                if (!hasServerLoadedRef.current) {
                    previousReportIds.current = new Set(currentServerData.map(r => r.id));
                    hasServerLoadedRef.current = true;
                } else {
                    const newReports = currentServerData.filter(
                        r => !previousReportIds.current.has(r.id) && r.data?.deviceId !== myDeviceId
                    );
                    newReports.forEach((r) => {
                        const memoLine = r.data?.memo ? `\n${r.data.memo}` : '';
                        window.dispatchEvent(
                            new CustomEvent('saigai-foreground-alert', {
                                detail: {
                                    id: `report:${r.id}`,
                                    type: 'report',
                                    title: `🚨災害情報: ${r.data?.corp || '消防団'}より報告`,
                                    body: `${r.data?.category || '新規報告'}${memoLine}`,
                                },
                            })
                        );
                    });
                    previousReportIds.current = new Set(currentServerData.map(r => r.id));
                }

                currentServerDataRef.current = currentServerData;
                refreshData(currentServerData);
            }, (error) => {
                console.error("Firestore error:", error);
                setStatus('error');
            });

            // 共通ポリシーJSONの読み込み
            fetch('/security_policy.json')
                .then(res => res.json())
                .then(data => setPolicyData(data))
                .catch(err => console.error("Failed to load policy:", err));

            return () => {
                unsubscribe();
                if (mapAbortControllerRef.current) {
                    mapAbortControllerRef.current.abort();
                }
                window.removeEventListener('online', handleOnlineStatus);
                window.removeEventListener('offline', handleOnlineStatus);
                window.removeEventListener('saigai-outbox-updated', handleOutboxUpdated);
                window.removeEventListener('saigai-switch-view', handleSwitchView);
            };
        } catch (err) {
            console.error(err);
            setStatus('error');
            return () => {
                if (mapAbortControllerRef.current) {
                    mapAbortControllerRef.current.abort();
                }
                window.removeEventListener('online', handleOnlineStatus);
                window.removeEventListener('offline', handleOnlineStatus);
                window.removeEventListener('saigai-outbox-updated', handleOutboxUpdated);
                window.removeEventListener('saigai-switch-view', handleSwitchView);
            };
        }
    }, []);


    const detectChangesAndNotify = () => {
        // 新着報告通知は onSnapshot 内（hasServerLoadedRef ガード付き）で一元実行する
    };


    const handleDelete = async (id) => {
        const target = reports.find(r => r.id === id);
        if (target && target.source === 'server') {
            alert('不正削除防止のため、送信済み報告の削除はできません。対応が完了した場合は編集ボタンから状況を「終了」に更新してください。');
            return;
        }
        if (!window.confirm('この未送信データを削除してもよろしいですか？')) return;
        setStatus('loading');
        try {
            // 1. Delete from Local Outbox
            await deleteFromOutbox(id);
            
            // 2. Update UI immediately by removing from state
            setReports(prev => prev.filter(r => r.id !== id));
            setStatus('success');
            
            // 3. Also trigger a full refresh to be sure
            refreshData(reports.filter(r => r.source === 'server' && r.id !== id));
        } catch (e) {
            console.error(e);
            alert('削除失敗: ' + e.message);
            setStatus('error');
        }
    };

    const mapCenter = useMemo(() => {
        const points = reports.filter(r => r.data?.location?.lat);
        if (points.length === 0) return OMURA_CITY_CENTER;
        const sumLat = points.reduce((sum, r) => sum + Number(r.data.location.lat), 0);
        const sumLng = points.reduce((sum, r) => sum + Number(r.data.location.lng), 0);
        return [sumLat / points.length, sumLng / points.length];
    }, [reports]);

    const hasLocationReports = useMemo(
        () => reports.some(r => r.data?.location?.lat && r.data?.location?.lng),
        [reports]
    );

    const pendingCount = useMemo(
        () => reports.filter(r => r.source === 'local').length,
        [reports]
    );

    // 端末に溜まった未送信報告を手動で一括再送する
    const handleManualSync = async () => {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
            alert('現在オフラインです。電波のある場所で再送してください。');
            return;
        }
        if (isSyncingOutbox) return;
        setIsSyncingOutbox(true);
        try {
            const res = await syncOutboxReports();
            await refreshData(currentServerDataRef.current);
            if (res.synced > 0) {
                setSyncNotice(`未送信の報告 ${res.synced}件 を送信しました。`);
                setTimeout(() => setSyncNotice(''), 5000);
            } else if (res.failed > 0) {
                alert('一部の報告の送信に失敗しました。電波状況をご確認の上、再度お試しください。');
            }
        } catch (err) {
            console.error('Manual sync failed:', err);
            alert('再送中にエラーが発生しました: ' + err.message);
        } finally {
            setIsSyncingOutbox(false);
        }
    };

    // 大村市全域（詳細）または現在地周辺の最大詳細地図を事前ダウンロードする
    const startOfflineMapDownload = async (mode, e) => {
        if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        if (mapDownloadProgress) return;
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
            alert('オフラインのため地図をダウンロードできません。電波の良い場所で実行してください。');
            return;
        }
        const controller = new AbortController();
        mapAbortControllerRef.current = controller;
        setMapDownloadMsg('');
        setDownloadModeLabel(mode === 'maxDetail' ? '周辺・最大詳細' : '大村市全域');
        setMapDownloadProgress({ completed: 0, total: 0 });
        try {
            let result;
            if (mode === 'maxDetail') {
                const center = mapInstanceRef.current
                    ? mapInstanceRef.current.getCenter()
                    : { lat: OMURA_CITY_CENTER[0], lng: OMURA_CITY_CENTER[1] };
                result = await downloadAreaMaxDetailMap(
                    center.lat,
                    center.lng,
                    (prog) => setMapDownloadProgress(prog),
                    controller.signal
                );
            } else {
                result = await downloadOmuraOfflineMap(
                    (prog) => setMapDownloadProgress(prog),
                    controller.signal
                );
            }
            setCachedTileCount(result.cachedCount);
            if (result.cancelled) {
                setMapDownloadMsg('地図の保存を中止しました');
            } else {
                setMapDownloadMsg(`保存完了（端末内の合計: ${result.cachedCount}枚）`);
            }
            setTimeout(() => setMapDownloadMsg(''), 5000);
        } catch (err) {
            console.error('Offline map download error:', err);
            alert(err.message || 'オフライン地図の保存に失敗しました。');
        } finally {
            mapAbortControllerRef.current = null;
            setMapDownloadProgress(null);
            setDownloadModeLabel('');
        }
    };

    const handleCancelOfflineMap = (e) => {
        if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        if (mapAbortControllerRef.current) {
            mapAbortControllerRef.current.abort();
        }
    };

    const handleClearOfflineMap = async (e) => {
        if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        if (mapDownloadProgress) return;
        if (!window.confirm('端末に保存したオフライン地図キャッシュを削除してもよろしいですか？')) return;
        await clearOfflineMapCache();
        setCachedTileCount(0);
        setMapDownloadMsg('地図キャッシュを削除しました');
        setTimeout(() => setMapDownloadMsg(''), 3000);
    };

    // CSV出力関数（BOM付きUTF-8でExcelが日本語を正しく読める）
    // ※列の並びは印刷一覧表と同じ順番
    const exportCSV = () => {
        const headers = ['管理番号', '日時', '分団', '位置座標(緯度,経度)', '災害内容', '詳細', '状況', '写真', '追加情報(メモ)'];
        const rows = [[...headers]];
        const sorted = [...reports].reverse();
        sorted.forEach((item) => {
            const report = item.data || {};
            const dateStr = (() => {
                try {
                    let d = report?.reportDate ? new Date(report.reportDate) : (item.created_at ? new Date(item.created_at) : null);
                    return (d && !isNaN(d.getTime())) ? d.toLocaleString('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '日時不明';
                } catch (e) { return '日時不明'; }
            })();
            const locationStr = (report?.location?.lat && report?.location?.lng)
                ? `${Number(report.location.lat).toFixed(5)},${Number(report.location.lng).toFixed(5)}`
                : '';
            rows.push([
                report?.managementId || '',
                dateStr,
                report?.corp || '',
                locationStr,
                report?.category || '',
                report?.categoryDetail || '',
                report?.status || '',
                report?.photos?.length > 0 ? '写真あり' : '',
                report?.memo || ''
            ]);
        });
        const bom = '\uFEFF';
        const csvContent = bom + rows.map(r =>
            r.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(',')
        ).join('\r\n');
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const now = new Date();
        const dateLabel = `${now.getFullYear()}${String(now.getMonth()+1).padStart(2,'0')}${String(now.getDate()).padStart(2,'0')}`;
        a.href = url;
        a.download = `disaster_report_${dateLabel}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    };

    const createStatusIcon = (status) => {
        let color = '#4b5563';
        switch (status) {
            case '対応中': color = '#dc2626'; break;
            case '応急処置済み２次対応者へ引き継ぎ': color = '#2563eb'; break;
            case '現場確認済み 対応不可': color = '#9333ea'; break;
            case '現場不明 差戻し': color = '#16a34a'; break;
            case '終了': color = '#000000'; break;
        }
        const svgIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="${color}" width="30" height="30" stroke="white" stroke-width="1.5"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z"/><circle cx="12" cy="9" r="2.5" fill="white"/></svg>`;
        return L.divIcon({ className: 'custom-icon', html: svgIcon, iconSize: [30, 30], iconAnchor: [15, 30], popupAnchor: [0, -30] });
    };

    const renderTimelineCards = () => {
        const statusBanners = (
            <>
                {syncNotice && (
                    <div className="mb-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-2xl px-4 py-3 text-xs font-black flex items-center gap-2 shadow-sm">
                        <CheckCircle2 size={18} className="text-emerald-600 shrink-0" />
                        <span>{syncNotice}</span>
                    </div>
                )}
                {pendingCount > 0 && (
                    <div className="mb-3 bg-amber-50 border-2 border-amber-300 text-amber-950 rounded-2xl p-3.5 shadow-sm flex items-center justify-between gap-3">
                        <div className="flex items-start gap-2.5 min-w-0">
                            {isOnline ? (
                                <UploadCloud size={20} className="text-amber-600 shrink-0 mt-0.5" />
                            ) : (
                                <WifiOff size={20} className="text-amber-700 shrink-0 mt-0.5" />
                            )}
                            <div className="min-w-0">
                                <div className="text-xs font-black text-amber-900">
                                    未送信の報告が {pendingCount}件 あります
                                </div>
                                <div className="text-[11px] font-bold text-amber-700 mt-0.5">
                                    {isOnline ? 'サーバーへ送信できます' : '電波回復時に自動送信されます'}
                                </div>
                            </div>
                        </div>
                        {isOnline && (
                            <button
                                type="button"
                                onClick={handleManualSync}
                                disabled={isSyncingOutbox}
                                className="shrink-0 bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs font-black px-3.5 py-2 rounded-xl shadow-sm transition-colors whitespace-nowrap"
                            >
                                {isSyncingOutbox ? '送信中...' : '今すぐ再送'}
                            </button>
                        )}
                    </div>
                )}
            </>
        );

        if (reports.length === 0) {
            return (
                <div>
                    {statusBanners}
                    <div className="flex flex-col items-center justify-center py-24 text-gray-400 bg-white rounded-2xl border border-dashed border-gray-200 mt-4">
                        <div className="w-16 h-16 bg-gray-50 rounded-full flex items-center justify-center mb-4">
                            <Info size={32} className="text-gray-300" />
                        </div>
                        <p className="font-bold text-base">現在、報告はありません</p>
                    </div>
                </div>
            );
        }

        return (
            <div className="space-y-3">
                {statusBanners}
                {reports.map((item) => {
                    const report = item.data;
                    const statusColors = {
                        '対応中': 'bg-red-600 text-white shadow-sm',
                        '応急処置済み２次対応者へ引き継ぎ': 'bg-blue-600 text-white shadow-sm',
                        '現場確認済み 対応不可': 'bg-purple-600 text-white shadow-sm',
                        '現場不明 差戻し': 'bg-green-700 text-white shadow-sm',
                        '終了': 'bg-gray-900 text-white shadow-sm',
                    };
                    const dateStr = (() => {
                        try {
                            let d = report?.reportDate ? new Date(report.reportDate) : (item.created_at ? new Date(item.created_at) : null);
                            return (d && !isNaN(d.getTime())) ? d.toLocaleString('ja-JP', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '日時不明';
                        } catch (e) { return '日時不明'; }
                    })();
                    const hasLoc = Boolean(report?.location?.lat && report?.location?.lng);
                    const isSelected = isDesktop && selectedReportId === item.id;

                    return (
                        <div
                            key={item.id}
                            onClick={() => {
                                if (isDesktop && hasLoc) {
                                    setSelectedReportId(item.id);
                                    setFocusLocation({
                                        lat: Number(report.location.lat),
                                        lng: Number(report.location.lng),
                                        id: item.id,
                                        ts: Date.now()
                                    });
                                }
                            }}
                            className={`bg-white rounded-2xl shadow-sm border overflow-hidden transition-all active:scale-[0.99] ${isDesktop && hasLoc ? 'cursor-pointer' : ''} ${isSelected ? 'ring-2 ring-blue-500 border-blue-400 bg-blue-50/20' : item.source === 'local' ? 'border-amber-300' : 'border-gray-100 hover:border-blue-100'}`}
                        >
                            {/* Status & Date Header (Restored but Larger) */}
                            <div className="flex justify-between items-center gap-2 px-4 py-2 bg-gray-50/80 border-b border-gray-100">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className={`px-3 py-1 rounded-md text-xs font-black shadow-sm ${statusColors[report?.status] || 'bg-gray-200 text-gray-700'}`}>
                                        {report?.status}
                                    </span>
                                    {item.source === 'local' && (
                                        <span className="px-2 py-0.5 rounded-md text-[10px] font-black bg-amber-100 text-amber-800 border border-amber-300 flex items-center gap-1 whitespace-nowrap">
                                            <UploadCloud size={12} /> 未送信（端末保存）
                                        </span>
                                    )}
                                </div>
                                <div className="flex flex-col items-end gap-0.5">
                                    {report?.managementId && (
                                        <div className="text-[10px] font-mono font-black text-gray-500 bg-gray-100/80 px-1.5 py-0.5 rounded border border-gray-200">
                                            No.{report.managementId}
                                        </div>
                                    )}
                                    <div className="flex items-center text-gray-900 text-sm font-black gap-1.5">
                                        <Clock size={14} className="text-gray-400" /> {dateStr}
                                    </div>
                                </div>
                            </div>

                            <div className="p-4 flex gap-4">
                                {/* Photo (Left) - Restored size */}
                                <div className="shrink-0">
                                    {report?.photos?.[0] ? (
                                        <RemoteImage
                                            src={report.photos[0]}
                                            alt="現場写真"
                                            className="w-24 h-28 object-cover rounded-2xl border border-gray-100 shadow-sm cursor-zoom-in"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                setSelectedImage(report.photos[0]);
                                            }}
                                        />
                                    ) : (
                                        <div className="w-24 h-28 bg-gray-50 rounded-2xl border border-dashed border-gray-100 flex flex-col items-center justify-center text-gray-300">
                                            <ImageIcon size={28} />
                                            <span className="text-[10px] font-bold mt-1 uppercase">No Photo</span>
                                        </div>
                                    )}
                                </div>

                                {/* Content (Right) - Larger Corp & Category */}
                                <div className="flex-1 min-w-0 flex flex-col justify-between pt-1">
                                    <div>
                                        <div className="text-sm font-black text-blue-700 mb-1 flex items-center gap-1">
                                            <MapPin size={14} /> {report?.corp}
                                        </div>
                                        <h2 className="text-xl font-black text-gray-900 leading-tight mb-2">
                                            {report?.category}
                                        </h2>
                                        {report?.memo && (
                                            <p className="text-sm text-gray-600 font-bold leading-relaxed whitespace-pre-wrap">
                                                {report.memo}
                                            </p>
                                        )}
                                    </div>

                                    <div className="flex items-center justify-between mt-4">
                                        <div className="flex gap-2">
                                            {item.source === 'local' && (
                                                <button
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        handleDelete(item.id);
                                                    }}
                                                    className="w-10 h-10 bg-red-50 text-red-600 rounded-xl flex items-center justify-center hover:bg-red-600 hover:text-white transition-all border border-red-100 shadow-sm"
                                                    title="削除"
                                                >
                                                    <Trash2 size={20} strokeWidth={2.5} />
                                                </button>
                                            )}
                                            <Link
                                                to="/report"
                                                state={{ reportData: { ...item.data, id: item.id } }}
                                                onClick={(e) => e.stopPropagation()}
                                                className="w-10 h-10 bg-blue-50 text-blue-600 rounded-xl flex items-center justify-center hover:bg-blue-600 hover:text-white transition-all border border-blue-100 shadow-sm"
                                                title="更新"
                                            >
                                                <Edit size={20} strokeWidth={2.5} />
                                            </Link>
                                            {report?.location && (
                                                <a
                                                    href={`https://www.google.com/maps/search/?api=1&query=${report.location.lat},${report.location.lng}`}
                                                    target="_blank"
                                                    rel="noreferrer"
                                                    onClick={(e) => e.stopPropagation()}
                                                    className="w-10 h-10 bg-green-50 text-green-700 rounded-xl flex items-center justify-center hover:bg-green-700 hover:text-white transition-all border border-green-100 shadow-sm"
                                                    title="地図"
                                                >
                                                    <MapPin size={20} strokeWidth={2.5} />
                                                </a>
                                            )}
                                        </div>
                                        <ChevronRight size={22} className="text-gray-300" />
                                    </div>
                                </div>
                            </div>
                        </div>
                    );
                })}
            </div>
        );
    };

    const renderMapView = () => (
        <div className="h-full w-full relative">
            <MapContainer center={mapCenter} zoom={13} maxZoom={18} style={{ height: '100%', width: '100%' }}>
                <OfflineGsiTileLayer />
                <CurrentLocationLayer hasReports={hasLocationReports} />
                <MapController
                    resizeKey={`${isTimelineOpen}-${Math.round(timelineWidth)}-${isDesktop}`}
                    focusLocation={focusLocation}
                    markerRefs={markerRefs}
                    mapInstanceRef={mapInstanceRef}
                />
                {reports.map((item) => {
                    const report = item.data;
                    if (!report?.location?.lat || !report?.location?.lng) return null;
                    return (
                        <Marker
                            key={item.id}
                            ref={(el) => {
                                if (el) markerRefs.current[item.id] = el;
                                else delete markerRefs.current[item.id];
                            }}
                            position={[Number(report.location.lat), Number(report.location.lng)]}
                            icon={createStatusIcon(report.status)}
                        >
                            <Popup>
                                <div className="p-1 min-w-[180px]">
                                    <div className="text-[10px] font-black text-blue-600">{report.corp}</div>
                                    <div className="font-bold text-gray-900 mb-1">{report.category}</div>
                                    {report.photos?.[0] && <RemoteImage src={report.photos[0]} className="w-full h-20 object-cover rounded-lg mb-2 shadow-sm" />}
                                    <div className="text-xs font-bold text-gray-600 mb-2">{report.status}</div>
                                    <Link to="/report" state={{ reportData: { ...item.data, id: item.id } }} className="text-blue-600 text-xs font-bold underline">詳細を確認</Link>
                                </div>
                            </Popup>
                        </Marker>
                    );
                })}
            </MapContainer>

            {/* オフライン地図保存メニュー（＋ボタンと重ならないよう右上へ配置） */}
            <div
                className="absolute top-3 right-3 z-[500] flex flex-col items-end gap-1.5"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
            >
                <button
                    type="button"
                    onClick={() => setShowOfflineMapMenu((prev) => !prev)}
                    className={`px-3 py-2 rounded-xl shadow-lg border text-xs font-black flex items-center gap-1.5 transition-all whitespace-nowrap ${
                        mapDownloadProgress
                            ? 'bg-blue-600 text-white border-blue-500'
                            : cachedTileCount > 0
                                ? 'bg-white/95 hover:bg-emerald-50 text-emerald-800 border-emerald-300'
                                : 'bg-white/95 hover:bg-orange-50 text-gray-900 border-gray-300'
                    }`}
                    title="電波のある場所で事前にオフライン地図を端末に保存します"
                >
                    {mapDownloadProgress ? (
                        <>
                            <Download size={14} className="animate-bounce" />
                            <span>
                                {mapDownloadProgress.total > 0
                                    ? `保存中 ${mapDownloadProgress.completed}/${mapDownloadProgress.total}`
                                    : '準備中...'}
                            </span>
                        </>
                    ) : cachedTileCount > 0 ? (
                        <>
                            <CheckCircle2 size={14} className="text-emerald-600" />
                            <span>オフライン地図（{cachedTileCount}枚）</span>
                        </>
                    ) : (
                        <>
                            <Download size={14} className="text-orange-600" />
                            <span>オフライン地図を準備</span>
                        </>
                    )}
                </button>

                {!showOfflineMapMenu && mapDownloadMsg && (
                    <div className="bg-emerald-600 text-white text-[11px] font-black px-3 py-1.5 rounded-xl shadow-lg">
                        {mapDownloadMsg}
                    </div>
                )}

                {showOfflineMapMenu && (
                    <div className="w-72 sm:w-80 bg-white/95 backdrop-blur-md rounded-2xl shadow-2xl border border-gray-200 p-3.5 text-left space-y-2.5">
                        <div className="flex items-center justify-between border-b border-gray-100 pb-2">
                            <span className="text-xs font-black text-gray-900">オフライン地図の保存（国土地理院）</span>
                            <button
                                type="button"
                                onClick={() => setShowOfflineMapMenu(false)}
                                className="w-6 h-6 rounded-full bg-gray-100 hover:bg-gray-200 flex items-center justify-center text-gray-600"
                                title="閉じる"
                            >
                                <X size={14} />
                            </button>
                        </div>

                        {mapDownloadProgress ? (
                            <div className="space-y-2 py-1">
                                <div className="flex justify-between text-[11px] font-black text-blue-700">
                                    <span>{downloadModeLabel} 保存中...</span>
                                    <span>
                                        {mapDownloadProgress.completed} / {mapDownloadProgress.total || '...'} 枚
                                    </span>
                                </div>
                                <div className="w-full h-2.5 bg-gray-200 rounded-full overflow-hidden">
                                    <div
                                        className="h-full bg-blue-600 transition-all duration-200"
                                        style={{
                                            width: mapDownloadProgress.total > 0
                                                ? `${Math.min(100, Math.round((mapDownloadProgress.completed / mapDownloadProgress.total) * 100))}%`
                                                : '10%',
                                        }}
                                    />
                                </div>
                                <button
                                    type="button"
                                    onClick={handleCancelOfflineMap}
                                    className="w-full py-1.5 rounded-xl bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-xs font-black transition-colors"
                                >
                                    保存を中止する
                                </button>
                            </div>
                        ) : (
                            <div className="space-y-2">
                                <button
                                    type="button"
                                    onClick={(e) => startOfflineMapDownload('omura', e)}
                                    className="w-full text-left p-2.5 rounded-xl bg-orange-50 hover:bg-orange-100 border border-orange-200 transition-colors"
                                >
                                    <div className="text-xs font-black text-orange-900">① 大村市全域を保存（おすすめ・ズーム11〜16）</div>
                                    <div className="text-[10px] font-bold text-orange-700 mt-0.5">約30MB・約30秒で全域保存。圏外で最大拡大しても白抜けせず表示されます</div>
                                </button>
                                <button
                                    type="button"
                                    onClick={(e) => startOfflineMapDownload('maxDetail', e)}
                                    className="w-full text-left p-2.5 rounded-xl bg-blue-50 hover:bg-blue-100 border border-blue-200 transition-colors"
                                >
                                    <div className="text-xs font-black text-blue-900">② 今の画面周辺を最大詳細で保存（ズーム16〜18）</div>
                                    <div className="text-[10px] font-bold text-blue-700 mt-0.5">家屋1軒・細い路地まで保存（中心から約2.5km四方）</div>
                                </button>
                                <p className="text-[10px] text-gray-500 font-bold leading-snug">
                                    ※担当分団エリアを地図中央に映して②を押すと、最大詳細まで圏外で表示できます。
                                </p>
                            </div>
                        )}

                        {mapDownloadMsg && (
                            <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-black px-2.5 py-1.5 rounded-xl">
                                {mapDownloadMsg}
                            </div>
                        )}

                        <div className="flex items-center justify-between pt-1.5 border-t border-gray-100 text-[11px]">
                            <span className="font-bold text-gray-600">端末保存済み：{cachedTileCount}枚</span>
                            {cachedTileCount > 0 && !mapDownloadProgress && (
                                <button
                                    type="button"
                                    onClick={handleClearOfflineMap}
                                    className="text-red-600 font-bold hover:underline"
                                >
                                    キャッシュを削除
                                </button>
                            )}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );

    const isDashboardMode = isDesktop && (viewMode === 'list' || viewMode === 'map');
    const isMobileMapMode = !isDesktop && viewMode === 'map';

    return (
        <div className={`mx-auto bg-gray-50 print:bg-white print:max-w-none print:w-full print:h-auto print:overflow-visible print:pb-0 relative font-sans ${isDashboardMode ? 'w-full h-screen overflow-hidden flex flex-col' : isMobileMapMode ? 'max-w-md w-full h-[100dvh] overflow-hidden flex flex-col pb-0' : isDesktop ? 'w-full min-h-screen flex flex-col pb-6' : 'max-w-md min-h-screen pb-8'}`}>
            {/* Header */}
            {isDesktop ? (
                <AppHeader
                    badge={
                        <span className="hidden xl:inline-block px-2 py-0.5 rounded-full bg-white/15 border border-white/25 text-[11px] font-black text-white whitespace-nowrap">
                            本部PC表示
                        </span>
                    }
                    centerContent={
                        <div className="flex bg-black/25 p-1 rounded-xl border border-white/15">
                            <button
                                onClick={() => setViewMode('list')}
                                className={`px-3 lg:px-4 py-1.5 text-xs lg:text-sm font-black rounded-lg flex items-center gap-1.5 lg:gap-2 transition-all whitespace-nowrap ${viewMode === 'list' || viewMode === 'map' ? 'bg-white text-orange-800 shadow-sm' : 'text-white/85 hover:text-white hover:bg-white/10'}`}
                            >
                                <LayoutDashboard size={16} /> 本部画面（地図＋一覧）
                            </button>
                            <button
                                onClick={() => setViewMode('live')}
                                className={`px-3 lg:px-4 py-1.5 text-xs lg:text-sm font-black rounded-lg flex items-center gap-1.5 lg:gap-2 transition-all whitespace-nowrap ${viewMode === 'live' ? 'bg-white text-orange-800 shadow-sm' : 'text-white/85 hover:text-white hover:bg-white/10'}`}
                            >
                                <Video size={16} /> LIVE配信
                            </button>
                            <button
                                onClick={() => setViewMode('table')}
                                className={`px-3 lg:px-4 py-1.5 text-xs lg:text-sm font-black rounded-lg flex items-center gap-1.5 lg:gap-2 transition-all whitespace-nowrap ${viewMode === 'table' ? 'bg-white text-orange-800 shadow-sm' : 'text-white/85 hover:text-white hover:bg-white/10'}`}
                            >
                                <TableProperties size={16} /> 一覧表
                            </button>
                        </div>
                    }
                    rightContent={
                        <Link to="/report" className="shrink-0">
                            <Button className="bg-white hover:bg-orange-50 text-orange-800 font-black px-3 lg:px-4 h-9 text-xs lg:text-sm rounded-xl shadow-md flex items-center gap-1.5 whitespace-nowrap">
                                <Plus size={18} strokeWidth={3} /> 新規報告
                            </Button>
                        </Link>
                    }
                    isLoading={status === 'loading'}
                />
            ) : (
                <AppHeader
                    isLoading={status === 'loading'}
                    bottomContent={
                        <div className="bg-white/95 backdrop-blur-md border-b border-gray-200 px-3 py-2">
                            <div className="flex bg-gray-100/90 p-1 rounded-xl">
                                {[
                                    { id: 'list', icon: List, label: 'タイムライン' },
                                    { id: 'map', icon: MapIcon, label: '地図表示' },
                                    { id: 'live', icon: Video, label: 'LIVE配信' },
                                    { id: 'table', icon: TableProperties, label: '一覧表' }
                                ].map((tab) => (
                                    <button
                                        key={tab.id}
                                        onClick={() => setViewMode(tab.id)}
                                        className={`flex-1 py-2 text-xs sm:text-sm font-bold rounded-lg flex items-center justify-center gap-1 transition-all ${viewMode === tab.id ? 'bg-white text-orange-700 shadow-sm font-black' : 'text-gray-500 hover:text-gray-700'}`}
                                    >
                                        <tab.icon size={15} /> {tab.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                    }
                />
            )}

            {/* Main Content */}
            <main className={isDashboardMode || isMobileMapMode ? 'flex-1 min-h-0 flex overflow-hidden p-0' : isDesktop ? 'px-6 py-4 print:p-0 flex-1' : 'px-3 pt-3 print:p-0'}>
                {isDashboardMode ? (
                    <div ref={splitContainerRef} className="flex w-full h-full overflow-hidden relative bg-gray-100">
                        {/* 左側：タイムラインパネル */}
                        {isTimelineOpen && (
                            <section
                                style={{ width: `${timelineWidth}%` }}
                                className="h-full flex flex-col bg-gray-50 border-r border-gray-200 shrink-0 min-w-[220px]"
                            >
                                <div className="px-4 py-2.5 bg-white border-b border-gray-200 flex items-center justify-between shrink-0">
                                    <div className="flex items-center gap-2">
                                        <List size={16} className="text-blue-600" />
                                        <span className="text-sm font-black text-gray-800">タイムライン（{reports.length}件）</span>
                                    </div>
                                    <button
                                        onClick={() => setIsTimelineOpen(false)}
                                        className="px-2.5 py-1 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-bold flex items-center gap-1 transition-colors"
                                        title="タイムラインを閉じて地図を全画面表示"
                                    >
                                        <PanelLeftClose size={15} /> 閉じる
                                    </button>
                                </div>
                                <div className="flex-1 overflow-y-auto p-3">
                                    {renderTimelineCards()}
                                </div>
                            </section>
                        )}

                        {/* 中央：マウスドラッグで幅調整可能な境界線スプリッター */}
                        {isTimelineOpen && (
                            <div
                                onPointerDown={handleResizeStart}
                                className="w-3 h-full bg-gray-200 hover:bg-blue-400 active:bg-blue-600 cursor-col-resize relative flex items-center justify-center shrink-0 transition-colors select-none z-20 group"
                                title="左右にドラッグして幅を調整"
                            >
                                <button
                                    type="button"
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onClick={() => setIsTimelineOpen(false)}
                                    className="absolute top-6 -right-3.5 w-7 h-7 rounded-full bg-white border border-gray-300 shadow-md flex items-center justify-center text-gray-600 hover:text-blue-600 hover:border-blue-400 transition-colors z-30"
                                    title="タイムラインを閉じる"
                                >
                                    <ChevronLeft size={16} />
                                </button>
                                <GripVertical size={14} className="text-gray-500 group-hover:text-white pointer-events-none" />
                            </div>
                        )}

                        {/* 右側：ワイド地図エリア */}
                        <section className={`flex-1 h-full relative min-w-0 ${isResizing ? 'pointer-events-none' : ''}`}>
                            {!isTimelineOpen && (
                                <button
                                    type="button"
                                    onClick={() => setIsTimelineOpen(true)}
                                    className="absolute top-3 left-14 z-[500] bg-white hover:bg-blue-50 text-gray-900 border border-gray-300 shadow-lg px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 transition-all"
                                >
                                    <PanelLeftOpen size={16} className="text-blue-600" />
                                    タイムラインを開く（{reports.length}件）
                                </button>
                            )}
                            <div className="h-full w-full relative z-0">
                                {renderMapView()}
                            </div>
                        </section>
                    </div>
                ) : viewMode === 'list' ? (
                    renderTimelineCards()
                ) : viewMode === 'map' ? (
                    <div className="w-full h-full relative z-0">
                        {renderMapView()}
                    </div>
                ) : viewMode === 'table' ? (
                    <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-x-auto print:border-none print:shadow-none print:p-0 p-1 mb-10">
                        <div className="p-4 flex justify-between items-center print-only-hide border-b border-gray-100">
                            <div>
                                <h2 className="text-lg font-black text-gray-800">報告一覧表（本部管理用）</h2>
                                <p className="text-xs text-gray-500 font-bold mt-1 tracking-widest">※古い報告順に表示しています。</p>
                            </div>
                            <div className="flex items-center gap-2">
                                <Button className="flex items-center gap-2 bg-green-700 shadow-md text-white px-4" onClick={exportCSV}>
                                    <FileSpreadsheet size={18} /> CSV出力
                                </Button>
                                <Button className="flex items-center gap-2 bg-gray-800 shadow-md text-white px-4" onClick={() => window.print()}>
                                    <Printer size={18} /> 印刷する
                                </Button>
                            </div>
                        </div>
                        <table className="w-full text-left border-collapse text-sm min-w-[900px] bg-white print:min-w-0">
                            <thead>
                                <tr className="bg-gray-50 border-b border-gray-200 text-gray-600 font-black text-sm print:text-[10px]">
                                    <th className="py-3 px-3 whitespace-nowrap">管理番号</th>
                                    <th className="py-3 px-3 whitespace-nowrap">日時</th>
                                    <th className="py-3 px-3 whitespace-nowrap">分団</th>
                                    <th className="py-3 px-3 whitespace-nowrap">位置座標</th>
                                    <th className="py-3 px-3">災害内容</th>
                                    <th className="py-3 px-3 whitespace-nowrap">状況</th>
                                    <th className="py-3 px-3 whitespace-nowrap">写真</th>
                                    <th className="py-3 px-3">追加情報(メモ)</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-100">
                                {[...reports].reverse().map((item) => {
                                    const report = item.data;
                                    const dateStr = (() => {
                                        try {
                                            let d = report?.reportDate ? new Date(report.reportDate) : (item.created_at ? new Date(item.created_at) : null);
                                            return (d && !isNaN(d.getTime())) ? d.toLocaleString('ja-JP', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '日時不明';
                                        } catch (e) { return '日時不明'; }
                                    })();
                                    return (
                                        <tr key={item.id} className="hover:bg-blue-50/50 transition-colors break-inside-avoid">
                                            <td className="py-2 px-3 font-mono text-xs print:text-[10px] whitespace-nowrap text-gray-500">{report?.managementId || '-'}</td>
                                            <td className="py-2 px-3 whitespace-nowrap print:text-[10px] font-bold text-gray-700">{dateStr}</td>
                                            <td className="py-2 px-3 font-black print:text-[10px] text-gray-900 whitespace-nowrap">{report?.corp}</td>
                                            <td className="py-2 px-3 font-mono text-xs print:text-[9px] whitespace-nowrap text-gray-500">
                                                {report?.location?.lat && report?.location?.lng
                                                    ? `${Number(report.location.lat).toFixed(5)},${Number(report.location.lng).toFixed(5)}`
                                                    : <span className="text-gray-300">-</span>}
                                            </td>
                                            <td className="py-2 px-3 font-bold print:text-[10px] text-gray-800 whitespace-nowrap">
                                                {report?.category} 
                                                {report?.categoryDetail && <span className="text-gray-500 text-xs print:text-[9px] ml-1">({report.categoryDetail})</span>}
                                            </td>
                                            <td className="py-2 px-3 whitespace-nowrap">
                                                <span className="bg-gray-100 border border-gray-200 px-2 py-1 rounded text-xs print:text-[10px] font-black text-gray-700">
                                                    {report?.status}
                                                </span>
                                            </td>
                                            <td className="py-2 px-3 whitespace-nowrap">
                                                {report?.photos?.length > 0
                                                    ? <img
                                                        src={report.photos[0]}
                                                        alt="現場写真"
                                                        onClick={() => setSelectedImage(report.photos[0])}
                                                        className="cursor-zoom-in"
                                                        style={{ width: '40px', height: '40px', objectFit: 'cover', borderRadius: '4px', display: 'block' }}
                                                        onError={(e) => { e.target.style.display = 'none'; }}
                                                      />
                                                    : <span className="text-gray-300 text-xs">-</span>}
                                            </td>
                                            <td className="py-2 px-3 text-xs print:text-[10px] font-medium text-gray-600 max-w-[220px] md:max-w-md overflow-hidden text-ellipsis whitespace-nowrap md:whitespace-normal print:whitespace-normal print:max-w-none print:w-auto print:overflow-visible print:break-words">
                                                {report?.memo || ''}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                ) : (
                    <div className={`bg-white rounded-3xl p-2 sm:p-4 shadow-sm ${isDesktop ? 'max-w-7xl mx-auto' : ''}`}>
                        <LiveView />
                    </div>
                )}
            </main>

            {/* FAB (スマホ表示のみ) */}
            {!isDesktop && (
                <Link to="/report" className="fixed bottom-6 right-5 z-[600]">
                    <button className="bg-red-600 hover:bg-red-700 text-white rounded-2xl w-16 h-16 flex items-center justify-center shadow-2xl transition-transform active:scale-90 ring-4 ring-white">
                        <Plus size={36} strokeWidth={3} />
                    </button>
                </Link>
            )}

            {/* Fullscreen Image Overlay */}
            {selectedImage && (
                <div className="fixed inset-0 z-[3000] bg-black/95 backdrop-blur-xl flex flex-col pt-10 px-4" onClick={() => setSelectedImage(null)}>
                    <div className="flex justify-end p-4">
                        <button className="w-12 h-12 bg-white/10 rounded-full flex items-center justify-center text-white text-2xl" onClick={() => setSelectedImage(null)}>✕</button>
                    </div>
                    <div className="flex-1 flex items-center justify-center p-4">
                        <RemoteImage src={selectedImage} alt="Full" className="max-w-full max-h-[80vh] object-contain rounded-2xl shadow-2xl shadow-blue-500/20" />
                    </div>
                </div>
            )}
            {/* Footer with Version Indicator */}
            {isDashboardMode || isMobileMapMode ? (
                <footer className={`border-t border-gray-200 bg-white flex items-center justify-between shrink-0 ${isMobileMapMode ? 'py-1.5 px-3 text-[10px]' : 'py-2 px-6 text-[11px]'}`}>
                    <div className="flex items-center gap-3">
                        <span className="font-black text-gray-900 tracking-widest">SYSTEM VERSION: V3.0.0</span>
                        <button
                            onClick={() => setShowPolicy(true)}
                            className="text-blue-600 font-bold hover:underline"
                        >
                            システム運用ポリシー
                        </button>
                    </div>
                    <div className="hidden md:block text-[10px] text-gray-700 font-bold">
                        Copyright &copy; 2026 大村市消防団 田中哲也. All rights reserved.
                    </div>
                </footer>
            ) : (
                <footer className={`mt-8 ${isDesktop ? 'mb-8' : 'mb-12'} py-8 border-t border-gray-100 flex flex-col items-center gap-2 px-4`}>
                    <div className="flex items-center gap-2 text-gray-900">
                        <div className="w-6 h-px bg-gray-300"></div>
                        <span className="text-[10px] font-black uppercase tracking-[0.2em]">Fire Corps Report System</span>
                        <div className="w-6 h-px bg-gray-300"></div>
                    </div>
                    <div className="flex flex-col items-center">
                        <div className="bg-gray-100 px-3 py-1 rounded-full border border-gray-300 shadow-inner">
                            <span className="text-[10px] text-gray-900 font-black tracking-widest">SYSTEM VERSION: V3.0.0</span>
                        </div>
                        <button 
                            onClick={() => setShowPolicy(true)} 
                            className="text-[10px] text-blue-500 font-bold hover:underline mt-1.5"
                        >
                            システム運用ポリシー
                        </button>
                    </div>
                    <div className="text-[9px] text-gray-900 font-bold text-center max-w-[320px] leading-relaxed mt-2">
                        Copyright &copy; 2026 大村市消防団 田中哲也. All rights reserved.<br />
                        本アプリに関する一切の権利（著作権を含む）は、開発者（大村市消防団 田中哲也）に帰属します。無断での複製、転載、再配布を禁じます。
                    </div>
                </footer>
            )}

            {/* Security Policy Modal */}
            {showPolicy && (
                <div className="fixed inset-0 z-[4000] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-white w-full max-w-lg rounded-2xl shadow-2xl flex flex-col max-h-[80vh] border border-gray-100">
                        {/* Modal Header */}
                        <div className="flex justify-between items-center p-4 border-b border-gray-100">
                            <h2 className="text-base font-black text-gray-900">
                                {policyData?.title || 'システム運用ポリシー'}
                            </h2>
                            <button 
                                onClick={() => setShowPolicy(false)}
                                className="w-8 h-8 rounded-full bg-gray-100 hover:bg-gray-200 flex items-center justify-center text-gray-500 text-sm font-bold"
                            >
                                ✕
                            </button>
                        </div>
                        {/* Modal Content */}
                        <div className="flex-1 overflow-y-auto p-5 text-xs text-gray-700 flex flex-col gap-4 select-none">
                            {policyData ? (
                                <>
                                    <p className="font-bold leading-relaxed">{policyData.preamble}</p>
                                    {policyData.sections.map((section, idx) => (
                                        <div key={idx} className="flex flex-col gap-1.5 text-left">
                                            <h3 className="font-black text-gray-900 border-l-4 border-orange-500 pl-2 text-sm">{section.title}</h3>
                                            {section.text && <p className="leading-relaxed whitespace-pre-wrap">{section.text}</p>}
                                            {section.sub && (
                                                <div className="flex flex-col gap-2 pl-2">
                                                    {section.sub.map((sub, sidx) => (
                                                        <div key={sidx} className="flex flex-col gap-1">
                                                            <h4 className="font-bold text-gray-800">{sub.title}</h4>
                                                            <p className="leading-relaxed whitespace-pre-wrap">{sub.text}</p>
                                                            {sub.bullets && (
                                                                <ul className="list-disc pl-4 flex flex-col gap-0.5 text-gray-600">
                                                                    {sub.bullets.map((b, bidx) => <li key={bidx}>{b}</li>)}
                                                                </ul>
                                                            )}
                                                        </div>
                                                    ))}
                                                </div>
                                            )}
                                            {section.bullets && (
                                                <ul className="list-disc pl-4 flex flex-col gap-0.5 text-gray-600">
                                                    {section.bullets.map((b, bidx) => <li key={bidx}>{b}</li>)}
                                                </ul>
                                            )}
                                        </div>
                                    ))}
                                </>
                            ) : (
                                <div className="text-center py-10 font-bold text-gray-400">ポリシーを読み込み中...</div>
                            )}
                        </div>
                        {/* Modal Footer */}
                        <div className="p-4 border-t border-gray-100 flex justify-end">
                            <button
                                onClick={() => setShowPolicy(false)}
                                className="px-5 py-2.5 bg-gray-900 text-white font-bold text-xs rounded-xl shadow-md hover:bg-gray-800"
                            >
                                閉じる
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
