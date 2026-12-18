import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png';
import markerIcon from 'leaflet/dist/images/marker-icon.png';
import markerShadow from 'leaflet/dist/images/marker-shadow.png';

// 国土地理院の標準地図タイル設定（日本の消防活動・オフラインキャッシュ対応）
export const GSI_TILE_URL = 'https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png';
export const GSI_TILE_ATTRIBUTION = '&copy; <a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noreferrer">国土地理院</a>';
export const MAP_TILE_CACHE_NAME = 'omura-gsi-map-tiles-v1';

// 大村市全域をカバーする緯度・経度範囲とキャッシュ対象ズームレベル
const OMURA_BOUNDS = {
    minLat: 32.845,
    maxLat: 33.015,
    minLng: 129.895,
    maxLng: 130.065,
};
const OMURA_ZOOM_LEVELS = [11, 12, 13, 14, 15];

/**
 * Leafletのデフォルトピン画像をローカル同梱アセットに設定する（外部CDN依存の排除）
 */
export function setupLocalLeafletIcons(L) {
    if (!L?.Icon?.Default) return;
    delete L.Icon.Default.prototype._getIconUrl;
    L.Icon.Default.mergeOptions({
        iconRetinaUrl: markerIcon2x,
        iconUrl: markerIcon,
        shadowUrl: markerShadow,
    });
}

function latLngToTile(lat, lng, zoom) {
    const n = Math.pow(2, zoom);
    const x = Math.floor(((lng + 180) / 360) * n);
    const latRad = (lat * Math.PI) / 180;
    const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
    return { x, y };
}

/**
 * 大村市エリアの事前ダウンロード対象タイルURL一覧を生成する
 */
export function getOmuraTileUrls() {
    const urls = [];
    for (const zoom of OMURA_ZOOM_LEVELS) {
        const nw = latLngToTile(OMURA_BOUNDS.maxLat, OMURA_BOUNDS.minLng, zoom);
        const se = latLngToTile(OMURA_BOUNDS.minLat, OMURA_BOUNDS.maxLng, zoom);
        for (let x = nw.x; x <= se.x; x++) {
            for (let y = nw.y; y <= se.y; y++) {
                urls.push(`https://cyberjapandata.gsi.go.jp/xyz/std/${zoom}/${x}/${y}.png`);
            }
        }
    }
    return urls;
}

/**
 * 現在端末にキャッシュされている地図タイルの枚数を取得する
 */
export async function getCachedTileCount() {
    if (typeof window === 'undefined' || !('caches' in window)) return 0;
    try {
        const cache = await caches.open(MAP_TILE_CACHE_NAME);
        const keys = await cache.keys();
        return keys.length;
    } catch (err) {
        console.warn('キャッシュ済み地図タイル数の取得に失敗しました:', err);
        return 0;
    }
}

/**
 * 大村市全域の地図タイルを事前ダウンロードして端末に保存する
 */
export async function downloadOmuraOfflineMap(onProgress) {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
        throw new Error('オフラインのため地図をダウンロードできません。電波の良い場所で実行してください。');
    }
    if (typeof window === 'undefined' || !('caches' in window)) {
        throw new Error('お使いのブラウザはオフライン地図キャッシュに対応していません。');
    }

    const urls = getOmuraTileUrls();
    const total = urls.length;
    const cache = await caches.open(MAP_TILE_CACHE_NAME);

    let completed = 0;
    let failed = 0;
    const missingUrls = [];

    // すでにキャッシュ済みのタイルはスキップ
    for (const url of urls) {
        const existing = await cache.match(url, { ignoreVary: true });
        if (existing) {
            completed += 1;
        } else {
            missingUrls.push(url);
        }
    }

    if (onProgress) {
        onProgress({ completed, total, failed });
    }

    // 6並列で安全にダウンロードしてキャッシュへ保存
    const BATCH_SIZE = 6;
    for (let i = 0; i < missingUrls.length; i += BATCH_SIZE) {
        const batch = missingUrls.slice(i, i + BATCH_SIZE);
        await Promise.all(
            batch.map(async (url) => {
                try {
                    let response;
                    try {
                        response = await fetch(url, { mode: 'cors' });
                    } catch {
                        response = await fetch(url, { mode: 'no-cors' });
                    }
                    if (response && (response.ok || response.type === 'opaque')) {
                        await cache.put(url, response.clone());
                    } else {
                        failed += 1;
                    }
                } catch {
                    failed += 1;
                } finally {
                    completed += 1;
                }
            })
        );

        if (onProgress) {
            onProgress({ completed, total, failed });
        }
    }

    const cachedCount = await getCachedTileCount();
    return { total, completed, failed, cachedCount };
}
