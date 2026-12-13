import React, { useState, useEffect } from 'react';

/**
 * 消防団アプリ群で統一規格とした共通ブランドヘッダー
 * 「Live 大村市消防団」のテーマカラー（深い防災オレンジ系）で表示する
 */
export default function AppHeader({
    badge = null,
    centerContent = null,
    rightContent = null,
    bottomContent = null,
    isLoading = false,
}) {
    const [isOnline, setIsOnline] = useState(() =>
        typeof navigator !== 'undefined' ? navigator.onLine : true
    );

    // 通信状態（オンライン／オフライン）をリアルタイムで監視
    useEffect(() => {
        if (typeof window === 'undefined') return;
        const handleOnline = () => setIsOnline(true);
        const handleOffline = () => setIsOnline(false);

        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);
        return () => {
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
        };
    }, []);

    return (
        <header className="sticky top-0 z-[100] shadow-md shrink-0">
            <div className="relative">
                {/* 1段目：共通ブランド帯（アイコン＋アプリ名＋オンライン状態＋右ボタン） */}
                <div className="bg-gradient-to-r from-[#c2410c] to-[#9a3412] border-b border-white/15 px-3 md:px-5 py-2.5 flex items-center justify-between gap-2">
                    {/* 左側ブロック */}
                    <div className="flex items-center gap-2.5 min-w-0">
                        <img
                            src="/pwa-192x192.png"
                            alt="Live 大村市消防団"
                            className="w-9 h-9 rounded-xl object-cover shadow-md border border-white/25 shrink-0 bg-white"
                        />
                        <h1 className="text-base sm:text-lg font-black text-white tracking-tight leading-none whitespace-nowrap">
                            Live 大村市消防団
                        </h1>
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/35 border border-white/15 text-[11px] font-bold text-white whitespace-nowrap shrink-0">
                            {isOnline ? (
                                <>
                                    <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.8)]" />
                                    オンライン
                                </>
                            ) : (
                                <>
                                    <span className="w-2 h-2 rounded-full bg-amber-400" />
                                    オフライン
                                </>
                            )}
                        </span>
                        {badge}
                    </div>

                    {/* 中央スロット（PC表示時のナビゲーションタブ用） */}
                    {centerContent && (
                        <div className="flex items-center justify-center min-w-0">
                            {centerContent}
                        </div>
                    )}

                    {/* 右側スロット（アクションボタン用） */}
                    {rightContent && (
                        <div className="flex items-center shrink-0">
                            {rightContent}
                        </div>
                    )}
                </div>

                {/* 下部スロット（スマホ表示時の2段目タブバー用） */}
                {bottomContent}

                {/* 読み込み中インジケーター */}
                {isLoading && (
                    <div className="absolute bottom-0 left-0 h-0.5 bg-yellow-300 animate-progress w-full" />
                )}
            </div>
        </header>
    );
}
