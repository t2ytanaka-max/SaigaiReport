import { db_fs, storage } from './firebase';
import { ref, uploadString, getDownloadURL } from 'firebase/storage';
import { doc, setDoc, serverTimestamp } from 'firebase/firestore';
import { getOutbox, deleteFromOutbox } from './db';
import { getMyDeviceId } from './notifications';

let isSyncing = false;

/**
 * 1件の災害報告データをFirebase（Storage写真＋Firestore文書）へ送信する
 */
export async function uploadReportToFirebase(reportId, reportData) {
    if (!db_fs || !storage) {
        throw new Error('Firebaseが初期化されていません。');
    }

    const updatedPhotos = [];
    if (Array.isArray(reportData.photos) && reportData.photos.length > 0) {
        for (let i = 0; i < reportData.photos.length; i++) {
            const photoStr = reportData.photos[i];
            if (typeof photoStr === 'string' && photoStr.startsWith('data:')) {
                const photoRef = ref(storage, `photos/${reportId}/${Date.now()}_${i}.jpg`);
                await uploadString(photoRef, photoStr, 'data_url');
                const downloadURL = await getDownloadURL(photoRef);
                updatedPhotos.push(downloadURL);
            } else if (typeof photoStr === 'string') {
                updatedPhotos.push(photoStr);
            }
        }
    }

    // Firestore保存用にFileList等の不要オブジェクトを確実に除去
    const { photos_camera, photos_library, ...cleanData } = JSON.parse(JSON.stringify(reportData));

    const firestoreData = {
        ...cleanData,
        photos: updatedPhotos,
        timestamp: Date.now(),
        deviceId: cleanData.deviceId || getMyDeviceId(),
        updated_at: serverTimestamp(),
    };

    await setDoc(doc(db_fs, 'reports', String(reportId)), firestoreData);
    return firestoreData;
}

/**
 * 端末の送信待ちキュー（outbox）に溜まった未送信報告を順次サーバーへ送信する
 */
export async function syncOutboxReports() {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
        return { synced: 0, failed: 0, remaining: 0, skipped: true };
    }
    if (isSyncing) {
        return { synced: 0, failed: 0, remaining: 0, skipped: true };
    }

    isSyncing = true;
    let synced = 0;
    let failed = 0;
    let totalPending = 0;

    try {
        const rawItems = await getOutbox();
        const pendingItems = rawItems.filter((item) => item.status !== 'synced');
        totalPending = pendingItems.length;

        for (const item of pendingItems) {
            if (typeof navigator !== 'undefined' && !navigator.onLine) {
                failed += 1;
                continue;
            }
            try {
                await uploadReportToFirebase(item.id, item.data || {});
                await deleteFromOutbox(item.id);
                synced += 1;
            } catch (err) {
                console.error(`未送信報告(${item.id})の自動再送に失敗しました:`, err);
                failed += 1;
            }
        }

        if (synced > 0 && typeof window !== 'undefined') {
            window.dispatchEvent(
                new CustomEvent('saigai-outbox-updated', {
                    detail: { synced, failed },
                })
            );
        }

        return {
            synced,
            failed,
            remaining: Math.max(0, totalPending - synced),
            skipped: false,
        };
    } finally {
        isSyncing = false;
    }
}
