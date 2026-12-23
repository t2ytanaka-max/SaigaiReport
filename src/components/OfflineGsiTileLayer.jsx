import React, { useCallback } from 'react';
import { TileLayer } from 'react-leaflet';
import { GSI_TILE_URL, GSI_TILE_ATTRIBUTION, MAP_TILE_CACHE_NAME } from '../lib/offlineMap';

// 親タイルを背景画像として拡大表示する際にimgのエラーアイコンを消す1x1透明GIF
const TRANSPARENT_GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

/**
 * 圏外で未保存のズーム17〜18へ拡大した際に、端末に保存済みの親ズーム地図を自動で引き伸ばし、
 * 地図が真っ白になる（白抜けする）のを防ぐ国土地理院タイルレイヤー
 */
export default function OfflineGsiTileLayer() {
    const handleTileError = useCallback(async (e) => {
        const { tile, coords } = e || {};
        if (!tile || !coords || tile.dataset.fallbackApplied === '1') return;
        if (typeof window === 'undefined' || !('caches' in window) || coords.z <= 11) return;

        tile.dataset.fallbackApplied = '1';

        try {
            const cache = await caches.open(MAP_TILE_CACHE_NAME);
            for (let parentZ = coords.z - 1; parentZ >= 11; parentZ--) {
                const scale = Math.pow(2, coords.z - parentZ);
                const parentX = Math.floor(coords.x / scale);
                const parentY = Math.floor(coords.y / scale);
                const parentUrl = `https://cyberjapandata.gsi.go.jp/xyz/std/${parentZ}/${parentX}/${parentY}.png`;

                const matched = await cache.match(parentUrl, { ignoreVary: true });
                if (matched) {
                    const offsetX = coords.x - parentX * scale;
                    const offsetY = coords.y - parentY * scale;
                    tile.style.backgroundImage = `url("${parentUrl}")`;
                    tile.style.backgroundSize = `${256 * scale}px ${256 * scale}px`;
                    tile.style.backgroundPosition = `-${offsetX * 256}px -${offsetY * 256}px`;
                    tile.style.backgroundRepeat = 'no-repeat';
                    tile.src = TRANSPARENT_GIF;
                    break;
                }
            }
        } catch (err) {
            console.warn('オフライン地図の親タイル代替表示に失敗しました:', err);
        }
    }, []);

    return (
        <TileLayer
            url={GSI_TILE_URL}
            attribution={GSI_TILE_ATTRIBUTION}
            maxZoom={18}
            maxNativeZoom={18}
            eventHandlers={{
                tileerror: handleTileError,
            }}
        />
    );
}
