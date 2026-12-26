// Turn a chosen receipt file into the data URL the server expects. Phone photos are shrunk first
// (longest side 1800 px, JPEG) so they upload quickly on mobile data; PDFs are sent as they are.
import { fileToDataUrl } from '../api';

export async function prepareReceipt(file) {
  if (file.type === 'application/pdf' || !/^image\//.test(file.type) || file.type === 'image/gif') return fileToDataUrl(file);
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const url = c.toDataURL('image/jpeg', 0.85);
    return url.length < 40 ? fileToDataUrl(file) : url;
  } catch { return fileToDataUrl(file); }
}

export const CLAIM_CATS = ['Marketing', 'Storage', 'Delivery', 'Event', 'Platform Fee', 'Packaging', 'Travel', 'Meals', 'Office & supplies', 'Software', 'Other'];
