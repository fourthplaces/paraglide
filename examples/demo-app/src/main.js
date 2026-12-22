// Transit Corridor · Paraglide Live Demo
// 100% Paperclip-compiled Direct-DOM (`pc/host.pc` + `pc/runtime.pc`) — ZERO hand CSS, ZERO hand HTML.

import '@fourthplaces/paraglide/pc/tokens.pc.css';
import '@fourthplaces/paraglide/pc/host.pc.css';
import '@fourthplaces/paraglide/pc/runtime.pc.css';

import { createResearchPage } from '@fourthplaces/paraglide/pc/host.pc.dom.mjs';
import { createDemoPageShell } from '@fourthplaces/paraglide/pc/runtime.pc.dom.mjs';
import '@fourthplaces/paraglide';
import * as initialCompareMod from './comparePanel.js';

let compareMod = initialCompareMod;
let compareOpen = false;
let theme = 'dark';

const shell = createDemoPageShell();
const page = createResearchPage({ phase: 'idle', compareOpen: false, compareDisabled: false });

// Stamp Paperclip + source locations onto live host nodes so Paraglide captures exact code coordinates.
page.nodes.compareReady.setAttribute('data-pc-id', 'ResearchPage.compareReady');
page.nodes.compareReady.setAttribute('data-dw-src', 'src/comparePanel.js:12');
page.nodes.title.setAttribute('data-pc-id', 'ResearchPage.title');
page.nodes.title.setAttribute('data-dw-src', 'pc/host.pc:233');
page.nodes.mapPane.setAttribute('data-pc-id', 'ResearchPage.mapPane');
page.nodes.mapPane.setAttribute('data-dw-src', 'pc/host.pc:299');
page.nodes.emptyPane.setAttribute('data-pc-id', 'ResearchPage.emptyPane');
page.nodes.emptyPane.setAttribute('data-dw-src', 'src/comparePanel.js:12');
page.nodes.caption.setAttribute('data-pc-id', 'ResearchPage.caption');
page.nodes.story.setAttribute('data-pc-id', 'ResearchPage.story');

const channel = document.createElement('paraglide-channel');
channel.setAttribute('endpoint', '/__paraglide');
channel.setAttribute('project-id', 'transit-corridor');
channel.setAttribute('mode', 'dev');
channel.setAttribute('theme', theme);
document.body.appendChild(channel);

function syncPage() {
  const ctrl = compareMod.renderCompareControl(1);
  if (ctrl.disabled) compareOpen = false;
  page.update({
    compareOpen: !ctrl.disabled && compareOpen,
    compareDisabled: ctrl.disabled,
  });
  page.nodes.compareReady.disabled = ctrl.disabled;
  page.nodes.compareReady.title = ctrl.disabled ? ctrl.label : 'Compare sources';
}

page.nodes.compareReady.addEventListener('click', () => {
  const ctrl = compareMod.renderCompareControl(1);
  if (ctrl.disabled) return;
  compareOpen = !compareOpen;
  syncPage();
});

// Quiet theme toggle on the top-right Library button (Obsidian Dark <-> Paper Daylight).
page.nodes.libraryBtn.addEventListener('click', () => {
  theme = theme === 'dark' ? 'light' : 'dark';
  if (theme === 'light') {
    document.documentElement.setAttribute('data-pc-variant', 'light');
  } else {
    document.documentElement.removeAttribute('data-pc-variant');
  }
  channel.setAttribute('theme', theme);
});

shell.slots.content.set(page.root);
document.getElementById('app').replaceChildren(shell.root);
syncPage();

if (import.meta.hot) {
  import.meta.hot.accept('./comparePanel.js', (nextMod) => {
    if (nextMod) compareMod = nextMod;
    syncPage();
  });
}
