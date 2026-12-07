/**
 * Playwright demo walkthrough recorder -> docs/demo.webm (Section 9).
 * Also captures verified 1440x900 and 1920x1080 screenshots in docs/design/.
 */
import { chromium, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function findLocalBinary(prefix: string, relExe: string): string | undefined {
  const base = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
  if (!fs.existsSync(base)) return undefined;
  const dirs = fs.readdirSync(base).filter((d) => d.startsWith(prefix)).sort().reverse();
  for (const d of dirs) {
    const exe = path.join(base, d, relExe);
    if (fs.existsSync(exe)) return exe;
  }
  return undefined;
}

async function runWalkthrough(page: Page, designDir: string) {
  const baseUrl = process.env.GEOLYSIS_URL || 'http://127.0.0.1:5173';
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  await page.waitForSelector('#banner:has-text("Reconciled")', { timeout: 15_000 });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: path.join(designDir, 'verified_1440_overview.png') });

  // 1. Run reconciliation hero sequence (~11s)
  await page.click('#btnRun');
  await page.waitForTimeout(6200);
  await page.screenshot({ path: path.join(designDir, 'verified_1440_anim.png') });
  await page.waitForSelector('#banner:has-text("Reconciled")', { timeout: 25_000 });
  await page.waitForTimeout(1000);

  // 2. Guided tour walkthrough (includes overlap detail screenshot)
  await page.click('#btnTour');
  for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(1400);
    if (i === 3) {
      await page.screenshot({ path: path.join(designDir, 'verified_1440_detail.png') });
    }
    await page.click('#tcNext');
  }
  await page.waitForTimeout(1200);
  await page.click('#tcExit');

  // 3. Apply 3 sync batches
  for (let b = 0; b < 3; b++) {
    await page.click('#btnSync');
    await page.waitForTimeout(2600);
  }

  // 4. Inspect Conflict log & Audit trail tabs
  await page.click('button[role="tab"]:has-text("Conflict log")');
  await page.waitForTimeout(1000);
  await page.click('button[role="tab"]:has-text("Audit trail")');
  await page.waitForTimeout(1000);

  // 5. Verify 1920x1080 screenshot
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.click('button[aria-label="Fit to region"]');
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(designDir, 'verified_1920_overview.png') });
}

async function main() {
  const repoRoot = fs.existsSync(path.resolve(__dirname, '../apps'))
    ? path.resolve(__dirname, '..')
    : process.cwd();
  const outDir = path.join(repoRoot, 'docs');
  const designDir = path.join(outDir, 'design');
  fs.mkdirSync(designDir, { recursive: true });

  const executablePath = findLocalBinary('chromium-', path.join('chrome-win64', 'chrome.exe'));
  const ffmpegExe = findLocalBinary('ffmpeg-', 'ffmpeg-win64.exe');
  const browser = await chromium.launch({ headless: true, executablePath });

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  // Capture smooth JPEG screencast frames via CDP (Playwright ffmpeg has mjpeg decoder built-in)
  const cdp = await context.newCDPSession(page);
  const frames: Buffer[] = [];
  cdp.on('Page.screencastFrame', async (ev: { data: string; sessionId: number }) => {
    frames.push(Buffer.from(ev.data, 'base64'));
    await cdp.send('Page.screencastFrameAck', { sessionId: ev.sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 85, everyNthFrame: 1 });

  await runWalkthrough(page, designDir);

  await cdp.send('Page.stopScreencast').catch(() => {});
  await context.close();
  await browser.close();

  const targetWebm = path.join(outDir, 'demo.webm');
  if (ffmpegExe && frames.length > 0) {
    const mjpegFile = path.join(outDir, '.tmp_frames.mjpeg');
    fs.writeFileSync(mjpegFile, Buffer.concat(frames));
    const res = spawnSync(
      ffmpegExe,
      [
        '-y',
        '-f',
        'image2pipe',
        '-vcodec',
        'mjpeg',
        '-framerate',
        '10',
        '-i',
        mjpegFile,
        '-vf',
        'scale=1440:900:force_original_aspect_ratio=decrease,pad=1440:900:(ow-iw)/2:(oh-ih)/2',
        '-c:v',
        'libvpx',
        '-b:v',
        '1500k',
        targetWebm,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    fs.rmSync(mjpegFile, { force: true });
    if (res.status === 0 && fs.existsSync(targetWebm)) {
      console.log(`Saved demo walkthrough video (${frames.length} frames) to ${targetWebm}`);
    } else {
      console.warn('ffmpeg exited with status', res.status, res.stderr?.toString());
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
