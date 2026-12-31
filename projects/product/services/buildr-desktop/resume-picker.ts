import { BrowserWindow } from 'electron';
import type { ResumeRow } from './quit-session.ts';

const page = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>继续任务</title>
<style>
:root{color-scheme:light dark;--accent:light-dark(#075fc7,#80baff);--line:color-mix(in srgb,CanvasText 14%,transparent)}
body{font:14px/1.5 system-ui;margin:0;height:100vh;display:flex;flex-direction:column;overflow:hidden}
header{padding:20px 24px 15px}h1{font-size:20px;margin:0 0 6px}p{margin:0;color:color-mix(in srgb,CanvasText 70%,transparent)}
main{overflow:auto;flex:1;border-block:1px solid var(--line)}
label{display:flex;gap:12px;align-items:center;cursor:pointer;padding:12px 24px;border-bottom:1px solid var(--line)}
label:hover{background:color-mix(in srgb,CanvasText 4%,transparent)}label:has(:checked){background:color-mix(in srgb,var(--accent) 9%,transparent)}
input{width:17px;height:17px;margin:0;flex:none;accent-color:var(--accent)}
label div{min-width:0}b,small span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
b{display:block;font-weight:600}small{display:flex;align-items:center;gap:6px;margin-top:2px;font-size:12px;opacity:.75;white-space:nowrap}
small span:last-child{flex:none}small span+span::before{content:'·';margin-right:6px}
aside{overflow-wrap:anywhere;padding:12px 24px;font-size:13px}
footer{display:flex;align-items:center;gap:10px;padding:16px 24px}output{margin-right:auto;font-variant-numeric:tabular-nums}
button{font:inherit;font-weight:500;border:1px solid var(--line);background:Canvas;color:CanvasText;padding:6px 16px;border-radius:8px;cursor:pointer}
button:focus-visible,input:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
#resume{background:var(--accent);color:Canvas}button:disabled{opacity:.42;cursor:default}
</style><header><h1>继续上次的任务？</h1><p>只继续勾选的任务，未选的仍保留对话记录。不会自动回答问题或批准操作。</p></header>
<main aria-label="可接续的任务"></main><footer><output aria-live="polite"></output><button id="skip">不继续</button><button id="resume" disabled>继续所选</button></footer></html>`;

// Only display data enters the sandbox. The renderer cannot name a conversation or call the backend.
export async function pickSessions(
  parent: BrowserWindow,
  rows: ResumeRow[],
  notices: string[],
): Promise<number[]> {
  const modal = new BrowserWindow({
    parent,
    modal: true,
    show: false,
    width: 610,
    height: Math.min(640, 204 + rows.length * 66 + (notices.length ? 65 : 0)),
    minHeight: 300,
    minWidth: 460,
    autoHideMenuBar: true,
    minimizable: false,
    fullscreenable: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: false,
      partition: 'resume-picker',
    },
  });
  const web = modal.webContents;
  web.setWindowOpenHandler(() => ({ action: 'deny' }));
  web.on('will-navigate', (event) => event.preventDefault());
  const cancelled = new Promise<number[]>((resolve) => {
    modal.once('closed', () => resolve([]));
    web.once('render-process-gone', () => resolve([]));
  });
  try {
    await modal.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page));
    const choice = web.executeJavaScript(`new Promise(resolve=>{
      const rows=${JSON.stringify(rows)}, notices=${JSON.stringify(notices)};
      const main=document.querySelector('main'), skip=document.querySelector('#skip'), resume=document.querySelector('#resume');
      function add(parent,tag,text){const el=document.createElement(tag);el.textContent=text;parent.append(el);return el;}
      const boxes=rows.map(row=>{
        const label=add(main,'label',''), box=add(label,'input','');box.type='checkbox';
        const info=add(label,'div','');
        add(info,'b',row.title).title=row.title;
        const meta=add(info,'small','');
        add(meta,'span',row.directory).title=row.directory;
        add(meta,'span',row.model).title=row.model;
        add(meta,'span',row.permission);
        return box;
      });
      for(const notice of notices)add(main,'aside',notice);
      const selected=()=>boxes.flatMap((box,index)=>box.checked?[index]:[]);
      function update(){const count=selected().length;resume.disabled=!count;document.querySelector('output').textContent='已选 '+count+' / '+rows.length;}
      main.onchange=update;update();skip.focus();
      skip.onclick=()=>resolve([]);document.onkeydown=e=>{if(e.key==='Escape')resolve([])};
      resume.onclick=()=>resolve(selected());
    })`);
    modal.show();
    return await Promise.race([choice, cancelled]);
  } catch (error) {
    if (modal.isDestroyed()) return [];
    throw error;
  } finally {
    if (!modal.isDestroyed()) modal.destroy();
  }
}
