'use client';

import { useRef, useState } from 'react';
import styles from './local.module.css';

const options = {
  mac: {
    name: 'Apple silicon · All 11 models',
    args: '--native --all',
    note: 'Allow about 15 GiB for the model files, plus space for software and saved work. We tested video on a Mac with 64 GiB of memory.',
  },
  starter: {
    name: 'Apple silicon · 6 models',
    args: '--native musicvae vits',
    note: 'Start with the four browser image models, MusicVAE and VITS. The two audio models take about 160 MiB, plus space for software and saved work.',
  },
  linux: {
    name: 'Linux + NVIDIA · Experimental',
    args: '--docker sd-1-4 vits',
    note: 'This example selects Stable Diffusion 1.4 and VITS. Use a dedicated Linux machine with Python 3.10+, Docker Engine with Compose v2, NVIDIA drivers and the NVIDIA Container Toolkit. The image controller has privileged Docker access. This setup still needs hardware testing.',
  },
};

export function Setup() {
  const [platform, setPlatform] = useState<keyof typeof options>('mac');
  const [feedback, setFeedback] = useState('');
  const code = useRef<HTMLElement>(null);
  const { args, note } = options[platform];
  const docker = platform === 'linux';
  const commands = [
    './oldmodels doctor',
    './oldmodels download ' + args,
    './oldmodels install ' + args,
    './oldmodels start ' + args,
  ].join('\n');

  async function copy() {
    try {
      await navigator.clipboard.writeText(commands);
      setFeedback('Commands copied');
    } catch {
      if (code.current) {
        const selection = window.getSelection();
        selection?.selectAllChildren(code.current);
      }
      setFeedback('Copy the selected text manually.');
    }
  }

  return (
    <section className={styles.setup} aria-labelledby="setup-title" id="setup">
      <h2 id="setup-title">Installation</h2>
      <label htmlFor="platform">Choose your setup</label>
      <select id="platform" value={platform} onChange={event => {
        setPlatform(event.target.value as keyof typeof options);
        setFeedback('');
      }}>
        {Object.entries(options).map(([key, option]) =>
          <option value={key} key={key}>{option.name}</option>)}
      </select>
      <p>{note}</p>
      {!docker && <p>Install Node.js 22.23, npm, Python 3.10 or newer, uv, PostgreSQL 17 tools, FFmpeg with FFprobe and the Xcode Command Line Tools.</p>}
      <p>Use a clean copy of the source without hosted settings. Run these commands from that folder in Terminal.</p>
      <pre><code ref={code}>{commands}</code></pre>
      <div className={styles.copy}>
        <button type="button" onClick={copy}>Copy commands</button>
        <span role="status">{feedback}</span>
      </div>
      <p>When the app is ready, open <code>http://127.0.0.1:4338</code> in your browser. To stop it, run <code>./oldmodels stop {docker ? '--docker' : '--native'}</code> in a second terminal.</p>
    </section>
  );
}
