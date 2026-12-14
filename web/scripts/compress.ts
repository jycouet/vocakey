// Makes the .gz and .br copies of a folder's files, beside them: `bun scripts/compress.ts build/client/firmware`.
//
// The site's own files get theirs when it is built (adapter-bun's precompress), but not the firmware: it is added
// after the build, and the adapter would not compress a .bin anyway. The image does it once here (Dockerfile), and the
// server sends the copy a client takes (src/lib/server/front.ts). The app part goes from 2.0 MB to 1.3 MB; ESP Web
// Tools fetches each part as any download, so the browser unpacks it. A folder that is not there is not an error: a
// site built without firmware has none to compress.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const dir = process.argv[2];
if (!dir) {
	console.error('usage: bun scripts/compress.ts FOLDER');
	process.exit(2);
}

let names: string[] = [];
try {
	names = fs.readdirSync(dir).filter((name) => !name.endsWith('.gz') && !name.endsWith('.br'));
} catch {
	console.log(`compress: no ${dir}: nothing to do`);
}

for (const name of names) {
	const file = path.join(dir, name);
	if (!fs.statSync(file).isFile()) continue;
	const data = fs.readFileSync(file);
	const gz = zlib.gzipSync(data, { level: zlib.constants.Z_BEST_COMPRESSION });
	const br = zlib.brotliCompressSync(data, {
		params: {
			[zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY,
			[zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length
		}
	});
	fs.writeFileSync(`${file}.gz`, gz);
	fs.writeFileSync(`${file}.br`, br);
	console.log(`compress: ${name}: ${data.length} bytes, ${gz.length} as gzip, ${br.length} as brotli`);
}
