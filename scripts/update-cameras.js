// 更新內附的測速照相資料： npm run update-cameras
import { writeFile } from 'node:fs/promises';
import { DATA_FILE, download } from '../lib/cameras.js';

const data = await download();
await writeFile(DATA_FILE, JSON.stringify(data));
console.log(`已更新：${data.points.length} 個測速點、${data.sections.length} 個區間測速（${data.updated}）`);
