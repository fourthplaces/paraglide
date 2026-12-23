// ../../../dotwork/libs/pc-dom/src/targets.ts
function setControlDisabled(el, disabled) {
  if (!el) return;
  const tag = (el.tagName || "").toUpperCase();
  if (tag === "BUTTON" || tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || tag === "FIELDSET") {
    el.disabled = disabled;
  }
  if (disabled) {
    el.setAttribute?.("aria-disabled", "true");
    el.setAttribute?.("data-disabled", "true");
  } else {
    el.removeAttribute?.("aria-disabled");
    el.removeAttribute?.("data-disabled");
  }
}

// ../../../dotwork/libs/pc-dom/src/slots.ts
var SVG_NS = "http://www.w3.org/2000/svg";
function tpl(html, isSvg = false) {
  let cached = null;
  return () => {
    if (!cached) {
      const t = document.createElement("template");
      if (isSvg) {
        const trimmed = html.trimStart();
        if (trimmed.startsWith("<svg")) {
          t.innerHTML = trimmed;
          cached = t.content.firstChild;
        } else {
          t.innerHTML = `<svg xmlns="${SVG_NS}">${html}</svg>`;
          cached = t.content.firstChild?.firstChild ?? null;
        }
      } else {
        t.innerHTML = html;
        cached = t.content.firstChild;
      }
    }
    return cached.cloneNode(true);
  };
}
function createSlot(start, end, hasFallback = true, soleChild = false) {
  let fallbackNodes = null;
  let capturedFallback = !hasFallback;
  let showingFallback = hasFallback;
  let ownedText = null;
  function captureFallbackIfNeeded() {
    if (capturedFallback) return;
    capturedFallback = true;
    const nodes = [];
    let cur = start.nextSibling;
    while (cur && cur !== end) {
      const nxt = cur.nextSibling;
      cur.parentNode?.removeChild(cur);
      nodes.push(cur);
      cur = nxt;
    }
    if (nodes.length > 0) {
      fallbackNodes = nodes;
    }
  }
  function removeBetween() {
    let cur = start.nextSibling;
    while (cur && cur !== end) {
      const nxt = cur.nextSibling;
      cur.parentNode?.removeChild(cur);
      cur = nxt;
    }
    ownedText = null;
  }
  function restoreFallback() {
    removeBetween();
    if (fallbackNodes && end.parentNode) {
      for (let i = 0; i < fallbackNodes.length; i++) {
        end.parentNode.insertBefore(fallbackNodes[i], end);
      }
    }
    showingFallback = true;
  }
  function clearRaw() {
    captureFallbackIfNeeded();
    removeBetween();
    showingFallback = false;
  }
  function clear() {
    if (showingFallback) return;
    restoreFallback();
  }
  function set(value) {
    if (value === void 0 || value === null || value === false) {
      clear();
      return;
    }
    captureFallbackIfNeeded();
    if (typeof value === "string" || typeof value === "number") {
      const str = String(value);
      if (ownedText && ownedText.parentNode === end.parentNode) {
        if (ownedText.data !== str) ownedText.data = str;
      } else {
        removeBetween();
        ownedText = document.createTextNode(str);
        end.parentNode?.insertBefore(ownedText, end);
      }
      showingFallback = false;
      return;
    }
    removeBetween();
    if (Array.isArray(value)) {
      for (const n of value) {
        if (n instanceof Node) end.parentNode?.insertBefore(n, end);
        else if (n != null) end.parentNode?.insertBefore(document.createTextNode(String(n)), end);
      }
    } else if (typeof Node !== "undefined" && value instanceof Node) {
      end.parentNode?.insertBefore(value, end);
    } else {
      ownedText = document.createTextNode(String(value));
      end.parentNode?.insertBefore(ownedText, end);
    }
    showingFallback = false;
  }
  function insertBeforeEnd(node) {
    captureFallbackIfNeeded();
    showingFallback = false;
    end.parentNode?.insertBefore(node, end);
  }
  function destroy() {
    removeBetween();
    fallbackNodes = null;
  }
  return {
    start,
    end,
    soleChild,
    get parent() {
      return end.parentNode;
    },
    set,
    clear,
    clearRaw,
    insertBeforeEnd,
    destroy
  };
}

// ../../../dotwork/libs/pc-dom/src/scheduler.ts
function createScheduler(onError) {
  const dirty = /* @__PURE__ */ new Set();
  const postHooks = /* @__PURE__ */ new Set();
  let scheduled = false;
  let flushing = false;
  const reportError = (err) => {
    if (onError) onError(err);
    else if (typeof console !== "undefined" && typeof console.error === "function") {
      console.error("[pc-dom] flush error:", err);
    }
  };
  function flushSync() {
    if (flushing) return;
    flushing = true;
    scheduled = false;
    try {
      while (dirty.size > 0 || postHooks.size > 0) {
        if (dirty.size > 0) {
          const batch = Array.from(dirty).sort((a, b) => a.depth - b.depth);
          dirty.clear();
          for (let i = 0; i < batch.length; i++) {
            const task = batch[i];
            if (!task.alive || !task.preFlush) continue;
            try {
              task.preFlush();
            } catch (err) {
              reportError(err);
            }
          }
          for (let i = 0; i < batch.length; i++) {
            const task = batch[i];
            if (!task.alive) continue;
            try {
              task.flush();
            } catch (err) {
              reportError(err);
            }
            if (dirty.size > 0 && i + 1 < batch.length) {
              for (let j = i + 1; j < batch.length; j++) {
                if (batch[j].alive) dirty.add(batch[j]);
              }
              break;
            }
          }
          if (dirty.size > 0) continue;
        }
        if (postHooks.size > 0) {
          const hooks = Array.from(postHooks);
          postHooks.clear();
          for (let i = 0; i < hooks.length; i++) {
            try {
              hooks[i].read?.();
            } catch (err) {
              reportError(err);
            }
          }
          for (let i = 0; i < hooks.length; i++) {
            try {
              hooks[i].write?.();
            } catch (err) {
              reportError(err);
            }
          }
        }
      }
    } finally {
      flushing = false;
    }
  }
  function schedule(task) {
    if (!task.alive) return;
    dirty.add(task);
    if (!scheduled && !flushing) {
      scheduled = true;
      queueMicrotask(flushSync);
    }
  }
  function schedulePost(hook) {
    postHooks.add(hook);
    if (!scheduled && !flushing) {
      scheduled = true;
      queueMicrotask(flushSync);
    }
  }
  return {
    schedule,
    schedulePost,
    flushSync,
    get pendingCount() {
      return dirty.size + postHooks.size;
    }
  };
}

// ../../../dotwork/libs/pc-dom/src/interaction.ts
function bindInput(el, opts) {
  const field = el;
  let composing = false;
  let focused = false;
  let dirty = false;
  let settled = false;
  let committedValue = String(field.value ?? "");
  let lastEmittedValue = null;
  const onFocus = () => {
    focused = true;
    settled = false;
    lastEmittedValue = null;
  };
  const onCompStart = () => {
    composing = true;
    settled = false;
  };
  const onCompEnd = (ev) => {
    composing = false;
    dirty = true;
    settled = false;
    lastEmittedValue = field.value;
    opts.onInput?.(field.value, ev);
    opts.flushSync?.();
  };
  const onInputEv = (ev) => {
    if (composing) return;
    dirty = true;
    settled = false;
    lastEmittedValue = field.value;
    opts.onInput?.(field.value, ev);
    opts.flushSync?.();
  };
  const onChangeEv = (ev) => {
    if (composing) return;
    opts.onChange?.(field.value, ev);
    opts.flushSync?.();
  };
  const onKeyDown = (ev) => {
    const kev = ev;
    if (composing || kev.isComposing || kev.keyCode === 229) {
      return;
    }
    const isTextarea = field.tagName === "TEXTAREA";
    if (kev.key === "Enter" && (!isTextarea || !kev.shiftKey)) {
      if ((kev.metaKey || kev.ctrlKey) && opts.onAltEnter) {
        kev.preventDefault();
        kev.stopPropagation();
        settled = true;
        opts.onAltEnter(field.value, ev);
        opts.flushSync?.();
      } else if (opts.onEnter) {
        kev.preventDefault();
        kev.stopPropagation();
        settled = true;
        opts.onEnter(field.value, ev);
        opts.flushSync?.();
      } else if (!isTextarea && opts.onCommit) {
        kev.preventDefault();
        dirty = false;
        settled = true;
        committedValue = field.value;
        opts.onCommit(field.value, ev);
        opts.flushSync?.();
      }
    } else if (kev.key === "," && (kev.metaKey || kev.ctrlKey) && opts.onSettings) {
      kev.preventDefault();
      kev.stopPropagation();
      opts.onSettings(ev);
      opts.flushSync?.();
    } else if (kev.key === "ArrowDown" && opts.onMoveNext) {
      kev.preventDefault();
      opts.onMoveNext(ev);
      opts.flushSync?.();
    } else if (kev.key === "ArrowUp" && opts.onMovePrev) {
      kev.preventDefault();
      opts.onMovePrev(ev);
      opts.flushSync?.();
    } else if (kev.key === "Tab" && !kev.shiftKey && opts.onTab) {
      kev.preventDefault();
      kev.stopPropagation();
      opts.onTab(ev);
      opts.flushSync?.();
    } else if (kev.key === "Escape") {
      if (opts.onCancel) {
        kev.preventDefault();
        kev.stopPropagation();
        dirty = false;
        settled = true;
        field.value = committedValue;
        opts.onCancel(ev);
        opts.flushSync?.();
      }
    }
  };
  const onBlur = (ev) => {
    focused = false;
    if (settled) {
      dirty = false;
      return;
    }
    if (opts.onCommit && dirty) {
      dirty = false;
      settled = true;
      committedValue = field.value;
      opts.onCommit(field.value, ev);
      opts.flushSync?.();
    } else if (opts.onBlur && !composing) {
      dirty = false;
      settled = true;
      opts.onBlur(ev);
      opts.flushSync?.();
    }
  };
  const needsKeyDown = Boolean(
    opts.onCommit || opts.onEnter || opts.onAltEnter || opts.onCancel || opts.onMoveNext || opts.onMovePrev || opts.onTab || opts.onSettings
  );
  field.addEventListener("focus", onFocus);
  field.addEventListener("compositionstart", onCompStart);
  field.addEventListener("compositionend", onCompEnd);
  if (opts.onInput || opts.onCommit) field.addEventListener("input", onInputEv);
  if (opts.onChange) field.addEventListener("change", onChangeEv);
  if (needsKeyDown) field.addEventListener("keydown", onKeyDown);
  if (opts.onCommit || opts.onBlur) field.addEventListener("blur", onBlur);
  return {
    syncValue(next2) {
      const s = next2 ?? "";
      if (!focused && !dirty) {
        committedValue = s;
      }
      if (composing) return;
      if (focused && lastEmittedValue !== null && s === lastEmittedValue && field.value !== s) {
        return;
      }
      if (field.value !== s) {
        field.value = s;
      }
    },
    destroy() {
      field.removeEventListener("focus", onFocus);
      field.removeEventListener("compositionstart", onCompStart);
      field.removeEventListener("compositionend", onCompEnd);
      if (opts.onInput || opts.onCommit) field.removeEventListener("input", onInputEv);
      if (opts.onChange) field.removeEventListener("change", onChangeEv);
      if (needsKeyDown) field.removeEventListener("keydown", onKeyDown);
      if (opts.onCommit || opts.onBlur) field.removeEventListener("blur", onBlur);
    }
  };
}

// ../../../dotwork/libs/pc-dom/src/pcmRuntime.ts
function isSingleMachineCtx(v) {
  if (!v || typeof v !== "object") return false;
  const o = v;
  return typeof o.views === "object" && o.views !== null || typeof o.dispatch === "function" || typeof o.send === "function" || typeof o.subscribeView === "function";
}
function createPcmDomRuntime(ctxOrMap, components, opts) {
  const single = isSingleMachineCtx(ctxOrMap);
  const singleCtx = single ? ctxOrMap : null;
  const ctxMap = single ? null : ctxOrMap;
  const scheduler = opts?.scheduler ?? createScheduler();
  const viewCache = {};
  const dirtySet = /* @__PURE__ */ new Set();
  let allDirty = true;
  const evalSingleView = (ctx, viewName) => {
    const viewsRec = ctx.views;
    const fn = viewsRec?.[viewName];
    return typeof fn === "function" ? fn() : void 0;
  };
  const getViews = () => {
    if (singleCtx) {
      const viewsObj = singleCtx.views ?? {};
      if (allDirty) {
        for (const k of Object.keys(viewsObj)) {
          viewCache[k] = evalSingleView(singleCtx, k);
        }
        allDirty = false;
        dirtySet.clear();
      } else if (dirtySet.size > 0) {
        for (const k of dirtySet) {
          viewCache[k] = evalSingleView(singleCtx, k);
        }
        dirtySet.clear();
      }
      return viewCache;
    }
    if (ctxMap) {
      if (allDirty) {
        for (const [ctxName, ctx] of Object.entries(ctxMap)) {
          const bag = {};
          for (const k of Object.keys(ctx.views ?? {})) {
            bag[k] = evalSingleView(ctx, k);
          }
          viewCache[ctxName] = bag;
        }
        allDirty = false;
        dirtySet.clear();
      } else if (dirtySet.size > 0) {
        for (const full of dirtySet) {
          const dot = full.indexOf(".");
          if (dot > 0) {
            const ctxName = full.slice(0, dot);
            const viewName = full.slice(dot + 1);
            const ctx = ctxMap[ctxName];
            if (ctx) {
              const bag = viewCache[ctxName] ?? {};
              bag[viewName] = evalSingleView(ctx, viewName);
              viewCache[ctxName] = bag;
            }
          }
        }
        dirtySet.clear();
      }
    }
    return viewCache;
  };
  const resolveCtxAndFact = (fact) => {
    if (singleCtx) {
      const dot2 = fact.indexOf(".");
      return { ctx: singleCtx, name: dot2 > 0 ? fact.slice(dot2 + 1) : fact };
    }
    const dot = fact.indexOf(".");
    if (dot > 0 && ctxMap) {
      const ctxName = fact.slice(0, dot);
      return { ctx: ctxMap[ctxName] ?? null, name: fact.slice(dot + 1) };
    }
    return { ctx: null, name: fact };
  };
  const send = (fact, payload) => {
    const { ctx, name } = resolveCtxAndFact(fact);
    if (!ctx) return;
    const inRec = ctx.in;
    const inputFn = inRec?.[name];
    if (typeof inputFn === "function") {
      inputFn(payload);
    } else if (typeof ctx.dispatch === "function") {
      ctx.dispatch(name, payload);
    } else if (typeof ctx.send === "function") {
      ctx.send(name, payload);
    }
  };
  const canAccept = (fact) => {
    const { ctx, name } = resolveCtxAndFact(fact);
    if (!ctx || typeof ctx.canAccept !== "function") return true;
    return ctx.canAccept(name);
  };
  const subscribeView = (viewKey, listener) => {
    if (singleCtx) {
      const onDirty = () => {
        dirtySet.add(viewKey);
        listener();
      };
      if (typeof singleCtx.subscribeView === "function") {
        return singleCtx.subscribeView(viewKey, onDirty);
      }
      if (typeof singleCtx.subscribe === "function") {
        return singleCtx.subscribe(() => {
          allDirty = true;
          listener();
        });
      }
      return () => {
      };
    }
    const dot = viewKey.indexOf(".");
    if (dot > 0 && ctxMap) {
      const ctxName = viewKey.slice(0, dot);
      const viewName = viewKey.slice(dot + 1);
      const ctx = ctxMap[ctxName];
      if (!ctx) return () => {
      };
      const onDirty = () => {
        dirtySet.add(viewKey);
        listener();
      };
      if (typeof ctx.subscribeView === "function") {
        return ctx.subscribeView(viewName, onDirty);
      }
      if (typeof ctx.subscribe === "function") {
        return ctx.subscribe(() => {
          allDirty = true;
          listener();
        });
      }
    }
    return () => {
    };
  };
  const subscribe = (listener) => {
    const onAny = () => {
      allDirty = true;
      listener();
    };
    if (singleCtx) {
      return typeof singleCtx.subscribe === "function" ? singleCtx.subscribe(onAny) : () => {
      };
    }
    const unsubs = [];
    if (ctxMap) {
      for (const ctx of Object.values(ctxMap)) {
        if (typeof ctx.subscribe === "function") unsubs.push(ctx.subscribe(onAny));
      }
    }
    return () => {
      for (const u of unsubs) u();
    };
  };
  return {
    getViews,
    send,
    canAccept,
    subscribe,
    subscribeView,
    scheduler,
    components,
    externs: opts?.externs,
    transforms: opts?.transforms
  };
}
function pcmGetPath(root, segs) {
  let cur = root;
  for (let i = 0; i < segs.length; i += 1) {
    if (cur === null || cur === void 0 || typeof cur !== "object") return void 0;
    cur = cur[segs[i]];
  }
  return cur;
}
function pcmReadPayloadField(payload, key) {
  if (payload !== null && typeof payload === "object") {
    return payload[key];
  }
  return payload;
}
function pcmCreateDomComp(rt, name) {
  const factory = rt.components?.[name];
  if (typeof factory !== "function") {
    throw new Error(`pcm: missing registered DOM component factory "${name}"`);
  }
  return factory();
}
function pcmFocusAutofocus(root) {
  const n = root;
  if (!n) return false;
  const target = n.hasAttribute?.("autofocus") ? n : n.querySelector?.("[autofocus]");
  if (target && typeof target.focus === "function") {
    target.focus();
    if (typeof target.select === "function") target.select();
    return true;
  }
  return false;
}
function pcmCommitSlot(handle, slot, value, patch, changed = true) {
  const sh = handle.slots?.[slot];
  if (sh) {
    if (!changed) return;
    if (value === null || value === void 0 || Array.isArray(value) && value.length === 0) {
      sh.clear();
    } else {
      sh.set(value);
    }
  } else {
    patch[slot] = value;
  }
}
function pcmClearSlot(handle, slot) {
  const sh = handle.slots?.[slot];
  if (sh) sh.clear();
}

// ../../../tinkertank/libs/runtime/index.ts
var realClock = {
  now: () => Date.now(),
  setTimeout(fn, ms) {
    const h = globalThis.setTimeout(fn, ms);
    return () => globalThis.clearTimeout(h);
  }
};
var MAX_BUS_DRAIN_STEPS = 1e4;
function createContextBus() {
  const listeners = /* @__PURE__ */ new Set();
  const queue = [];
  let draining = false;
  return {
    publish(fact, payload, meta) {
      queue.push({ fact, payload, meta });
      if (draining) return;
      draining = true;
      let steps = 0;
      try {
        while (queue.length > 0) {
          if (++steps > MAX_BUS_DRAIN_STEPS) {
            queue.length = 0;
            throw new Error(
              `[ContextBus] Cycle limit exceeded (${MAX_BUS_DRAIN_STEPS} publications drained without quiescence; last fact: '${fact}')`
            );
          }
          const next2 = queue.shift();
          for (const fn of Array.from(listeners)) {
            fn(next2.fact, next2.payload, next2.meta);
          }
        }
      } finally {
        draining = false;
      }
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    }
  };
}
function asRecord(v) {
  return v && typeof v === "object" ? v : {};
}
function getHandler(table, key) {
  const rec = asRecord(table);
  const fn = rec[key];
  return typeof fn === "function" ? fn : void 0;
}
function callFn(fn, ...args) {
  return fn(...args);
}
function isPlainObject(v) {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}
function cloneSnapshot(v, depth = 0) {
  if (v === null || typeof v !== "object" || depth > 8) return v;
  if (Array.isArray(v)) {
    const out2 = new Array(v.length);
    for (let i = 0; i < v.length; i++) out2[i] = cloneSnapshot(v[i], depth + 1);
    return out2;
  }
  if (!isPlainObject(v)) return v;
  const out = {};
  for (const [k, val] of Object.entries(v)) {
    const cloned = cloneSnapshot(val, depth + 1);
    if (k === "__proto__") {
      Object.defineProperty(out, k, {
        value: cloned,
        enumerable: true,
        writable: true,
        configurable: true
      });
    } else {
      out[k] = cloned;
    }
  }
  return out;
}
function packArgs(fields, args) {
  if (args.length === 1 && fields.length > 0 && isPlainObject(args[0]) && fields[0] in args[0]) {
    return { ...args[0] };
  }
  const obj = {};
  for (let i = 0; i < fields.length; i++) {
    obj[fields[i]] = args[i];
  }
  return obj;
}
function resourceKeyOf(item) {
  if (typeof item === "string" || typeof item === "number") return String(item);
  if (isPlainObject(item) && typeof item.id === "string") return item.id;
  throw new Error(`Invalid resource key item (expected string, number, or { id: string }): ${JSON.stringify(item)}`);
}
function isPromiseLike(v) {
  return (typeof v === "object" || typeof v === "function") && v !== null && "then" in v && typeof v.then === "function";
}
function ancestorsOf(mspec, path) {
  const chain = [];
  let cur = path;
  while (cur) {
    chain.push(cur);
    cur = mspec.states[cur]?.parent ?? null;
  }
  chain.reverse();
  return chain;
}
function descendToLeaf(mspec, path) {
  const chain = ancestorsOf(mspec, path);
  let cur = path;
  while (true) {
    const initCh = mspec.states[cur]?.initialChild ?? null;
    if (!initCh) break;
    cur = `${cur}.${initCh}`;
    chain.push(cur);
  }
  return chain;
}
var runtimeIdentityBinders = /* @__PURE__ */ new WeakMap();
var ScopeNode = class _ScopeNode {
  core;
  parent;
  segment;
  scopePath;
  disposed = false;
  members = /* @__PURE__ */ new Map();
  children = /* @__PURE__ */ new Map();
  listeners = /* @__PURE__ */ new Set();
  regListeners = /* @__PURE__ */ new Set();
  unregListeners = /* @__PURE__ */ new Set();
  busListeners = /* @__PURE__ */ new Set();
  cachedInspection = null;
  notifyListeners;
  onMemberChange;
  api;
  constructor(core, parent, segment, scopePath) {
    this.core = core;
    this.parent = parent;
    this.segment = segment;
    this.scopePath = scopePath;
    this.notifyListeners = () => {
      for (const fn of this.listeners) fn();
    };
    this.onMemberChange = () => {
      this.invalidateUp();
    };
    const bus = {
      publish: (fact, payload, meta) => {
        if (this.disposed) return;
        this.core.publishOnScope(this.parent === null ? null : this, fact, payload, meta);
      },
      subscribe: (fn) => {
        this.busListeners.add(fn);
        return () => {
          this.busListeners.delete(fn);
        };
      }
    };
    this.api = {
      clock: core.clock,
      bus,
      scopeId: scopePath,
      parent: parent ? parent.api : null,
      batch: core.runBatch,
      deferNotify: core.deferNotify,
      createScope: (scopeOpts) => this.createChildScope(scopeOpts),
      register: (name, rt, regOpts) => this.registerMember(name, rt, regOpts),
      recordEvent: (context, at, type, payload, meta) => {
        this.core.recordEvent(context, at, type, payload, {
          ...meta,
          ...this.scopePath && !meta?.scope ? { scope: this.scopePath } : {}
        });
      },
      getContext: (name) => this.resolveContext(name),
      onRegister: (listener) => {
        this.regListeners.add(listener);
        return () => {
          this.regListeners.delete(listener);
        };
      },
      onUnregister: (listener) => {
        this.unregListeners.add(listener);
        return () => {
          this.unregListeners.delete(listener);
        };
      },
      inspect: () => this.inspectSubtree(),
      exportTrace: () => {
        if (this.parent === null) {
          return Object.freeze(this.core.flightTrace.slice());
        }
        const prefix = `${this.scopePath}/`;
        return Object.freeze(
          this.core.flightTrace.filter(
            (e) => !e.scope || e.scope === this.scopePath || e.scope.startsWith(prefix) || this.scopePath.startsWith(`${e.scope}/`)
          )
        );
      },
      clearTrace: () => {
        if (this.parent === null) {
          this.core.flightTrace.length = 0;
          return;
        }
        const prefix = `${this.scopePath}/`;
        let write = 0;
        for (let i = 0; i < this.core.flightTrace.length; i += 1) {
          const e = this.core.flightTrace[i];
          if (e.scope === this.scopePath || e.scope && e.scope.startsWith(prefix)) {
            continue;
          }
          this.core.flightTrace[write++] = e;
        }
        this.core.flightTrace.length = write;
      },
      replayTrace: (trace, replayClock) => this.replayTraceInScope(trace, replayClock),
      names: () => Array.from(this.collectEntries("").keys()),
      size: () => this.countEntries(),
      subscribe: (listener) => {
        this.listeners.add(listener);
        return () => {
          this.listeners.delete(listener);
        };
      },
      dispose: () => this.disposeScope()
    };
  }
  invalidateUp() {
    let cur = this;
    while (cur) {
      cur.cachedInspection = null;
      if (!cur.disposed) {
        this.core.deferNotify(cur.notifyListeners);
      }
      cur = cur.parent;
    }
  }
  getLocalLogicalEntry(name) {
    const exact = this.members.get(name);
    if (exact) return exact;
    for (const entry of this.members.values()) {
      if (entry.logicalName === name) return entry;
    }
    return void 0;
  }
  resolveContext(name) {
    const local = this.getLocalLogicalEntry(name);
    if (local) return local.rt;
    return this.parent ? this.parent.resolveContext(name) : void 0;
  }
  propagateRegister(logicalName, rt, isOrigin) {
    if (this.disposed) return;
    if (!isOrigin && this.getLocalLogicalEntry(logicalName)) {
      return;
    }
    for (const rl of Array.from(this.regListeners)) rl(logicalName, rt);
    for (const ch of Array.from(this.children.values())) {
      ch.propagateRegister(logicalName, rt, false);
    }
  }
  propagateUnregister(logicalName, rt, isOrigin) {
    if (this.disposed) return;
    if (!isOrigin && this.getLocalLogicalEntry(logicalName)) {
      return;
    }
    for (const ul of Array.from(this.unregListeners)) ul(logicalName, rt);
    for (const ch of Array.from(this.children.values())) {
      ch.propagateUnregister(logicalName, rt, false);
    }
  }
  registerMember(name, rt, regOpts) {
    if (this.disposed) {
      throw new Error(
        `[MachineGroup] Cannot register '${name}' on disposed scope '${this.scopePath || "root"}'`
      );
    }
    const prevLogical = this.getLocalLogicalEntry(name);
    if (regOpts?.instanceKey !== void 0 && (!regOpts.instanceKey || regOpts.instanceKey.includes("/"))) {
      throw new Error(
        `[MachineGroup] Invalid instanceKey '${regOpts.instanceKey}' (must be non-empty and must not contain '/')`
      );
    }
    const requestedLocal = regOpts?.instanceKey ?? name;
    let localKey = requestedLocal;
    let idx = 2;
    while (this.members.has(localKey)) {
      localKey = `${requestedLocal}#${idx++}`;
    }
    let qualifiedKey = this.scopePath ? `${this.scopePath}/${localKey}` : localKey;
    let qIdx = 2;
    while (this.core.qualifiedMembers.has(qualifiedKey)) {
      qualifiedKey = this.scopePath ? `${this.scopePath}/${requestedLocal}#${qIdx++}` : `${requestedLocal}#${qIdx++}`;
    }
    const mountGen = ++this.core.nextMountGeneration;
    runtimeIdentityBinders.get(rt)?.(qualifiedKey, mountGen);
    const unsub = rt.subscribe(this.onMemberChange);
    const entry = {
      logicalName: name,
      localKey,
      qualifiedKey,
      rt,
      unsub
    };
    this.members.set(localKey, entry);
    this.core.qualifiedMembers.set(qualifiedKey, { entry, scope: this });
    const isPrimaryLogical = !prevLogical || localKey === name;
    if (isPrimaryLogical) {
      this.propagateRegister(name, rt, true);
    } else if (localKey !== name) {
      for (const rl of Array.from(this.regListeners)) rl(localKey, rt);
    }
    this.invalidateUp();
    return () => {
      const existing = this.members.get(localKey);
      if (!existing || existing.rt !== rt) return;
      const wasActiveLogical = this.getLocalLogicalEntry(name)?.rt === rt;
      existing.unsub();
      this.members.delete(localKey);
      const qRec = this.core.qualifiedMembers.get(qualifiedKey);
      if (qRec && qRec.entry.rt === rt) {
        this.core.qualifiedMembers.delete(qualifiedKey);
      }
      if (!this.disposed && wasActiveLogical) {
        const replacement = this.resolveContext(name);
        if (replacement) {
          this.propagateRegister(name, replacement, true);
        } else {
          this.propagateUnregister(name, rt, true);
        }
      }
      this.invalidateUp();
    };
  }
  createChildScope(scopeOpts) {
    if (this.disposed) {
      throw new Error(
        `[MachineGroup] Cannot createScope() on disposed scope '${this.scopePath || "root"}'`
      );
    }
    let segment;
    if (scopeOpts?.id !== void 0) {
      segment = scopeOpts.id;
      if (!segment || segment.includes("/")) {
        throw new Error(
          `[MachineGroup] Invalid scope id '${segment}' (must be non-empty and must not contain '/')`
        );
      }
      if (this.children.has(segment)) {
        throw new Error(
          `[MachineGroup] Active child scope '${segment}' already exists in '${this.scopePath || "root"}'`
        );
      }
    } else {
      do {
        segment = `scope#${++this.core.nextAutoScopeId}`;
      } while (this.children.has(segment));
    }
    const childPath = this.scopePath ? `${this.scopePath}/${segment}` : segment;
    const child = new _ScopeNode(this.core, this, segment, childPath);
    this.children.set(segment, child);
    return child.api;
  }
  collectEntries(prefix, out = /* @__PURE__ */ new Map()) {
    for (const [localKey, entry] of this.members.entries()) {
      const k = prefix ? `${prefix}/${localKey}` : localKey;
      out.set(k, entry.rt);
    }
    for (const [seg, child] of this.children.entries()) {
      const nextPrefix = prefix ? `${prefix}/${seg}` : seg;
      child.collectEntries(nextPrefix, out);
    }
    return out;
  }
  countEntries() {
    let total = this.members.size;
    for (const child of this.children.values()) {
      total += child.countEntries();
    }
    return total;
  }
  inspectSubtree() {
    if (this.cachedInspection !== null) return this.cachedInspection;
    const out = {};
    for (const [k, rt] of this.collectEntries("").entries()) {
      out[k] = rt.inspect();
    }
    this.cachedInspection = Object.freeze(out);
    return this.cachedInspection;
  }
  isInSubtree(candidate) {
    let cur = candidate;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parent;
    }
    return false;
  }
  replayTraceInScope(trace, replayClock) {
    let replayed = 0;
    let prevAt = null;
    for (const entry of trace) {
      if (replayClock && prevAt !== null && entry.at > prevAt) {
        replayClock.advance(entry.at - prevAt);
      }
      prevAt = entry.at;
      if (entry.type.includes(".") || entry.type.includes("/") || entry.type.startsWith("after:")) {
        continue;
      }
      const qualified = this.core.qualifiedMembers.get(entry.context);
      let targetRt;
      if (qualified && (this.parent === null || this.isInSubtree(qualified.scope))) {
        targetRt = qualified.entry.rt;
      } else if (this.parent !== null) {
        targetRt = this.members.get(entry.context)?.rt;
      }
      if (targetRt) {
        targetRt.dispatch(entry.type, { ...entry.payload });
        replayed += 1;
      }
    }
    return replayed;
  }
  deliverBusSubtree(fact, payload, meta) {
    if (this.disposed) return;
    for (const fn of Array.from(this.busListeners)) {
      fn(fact, payload, meta);
    }
    for (const child of Array.from(this.children.values())) {
      child.deliverBusSubtree(fact, payload, meta);
    }
  }
  disposeScope() {
    if (this.disposed) return;
    this.disposed = true;
    this.core.runBatch(() => {
      const childList = Array.from(this.children.values()).reverse();
      this.children.clear();
      for (const child of childList) {
        child.disposeScope();
      }
      const entries = Array.from(this.members.values()).reverse();
      this.members.clear();
      for (const entry of entries) {
        const qRec = this.core.qualifiedMembers.get(entry.qualifiedKey);
        if (qRec && qRec.entry.rt === entry.rt) {
          this.core.qualifiedMembers.delete(entry.qualifiedKey);
        }
      }
      this.cachedInspection = null;
      for (const entry of entries) {
        entry.unsub();
        entry.rt.dispose();
      }
      if (this.parent) {
        if (this.parent.children.get(this.segment) === this) {
          this.parent.children.delete(this.segment);
        }
        this.parent.invalidateUp();
      } else {
        this.core.flightTrace.length = 0;
      }
      this.listeners.clear();
      this.regListeners.clear();
      this.unregListeners.clear();
      this.busListeners.clear();
    });
  }
};
function createMachineGroup(opts) {
  const clock = opts?.clock ?? realClock;
  const maxTrace = opts?.maxTraceEvents ?? 0;
  let batchDepth = 0;
  const deferredNotifiers = /* @__PURE__ */ new Set();
  const flushDeferred = () => {
    while (deferredNotifiers.size > 0) {
      const toRun = Array.from(deferredNotifiers);
      deferredNotifiers.clear();
      batchDepth += 1;
      try {
        for (const fn of toRun) fn();
      } finally {
        batchDepth -= 1;
      }
    }
  };
  const runBatch = (fn) => {
    batchDepth += 1;
    try {
      return fn();
    } finally {
      batchDepth -= 1;
      if (batchDepth === 0) {
        flushDeferred();
      }
    }
  };
  const deferNotify = (fn) => {
    if (batchDepth > 0) {
      deferredNotifiers.add(fn);
      return;
    }
    fn();
  };
  const busQueue = [];
  let busDraining = false;
  const core = {
    clock,
    maxTrace,
    flightTrace: [],
    traceSeq: 0,
    nextMountGeneration: 0,
    nextAutoScopeId: 0,
    qualifiedMembers: /* @__PURE__ */ new Map(),
    rootScope: null,
    runBatch,
    deferNotify,
    publishOnScope(targetScope, fact, payload, meta) {
      runBatch(() => {
        busQueue.push({ targetScope, fact, payload, meta });
        if (busDraining) return;
        busDraining = true;
        let steps = 0;
        try {
          while (busQueue.length > 0) {
            if (++steps > MAX_BUS_DRAIN_STEPS) {
              busQueue.length = 0;
              throw new Error(
                `[ContextBus] Cycle limit exceeded (${MAX_BUS_DRAIN_STEPS} publications drained without quiescence; last fact: '${fact}')`
              );
            }
            const next2 = busQueue.shift();
            const startNode = next2.targetScope ?? core.rootScope;
            startNode?.deliverBusSubtree(next2.fact, next2.payload, next2.meta);
          }
        } finally {
          busDraining = false;
        }
      });
    },
    recordEvent(context, at, type, payload, meta) {
      if (maxTrace <= 0) return;
      core.flightTrace.push({
        seq: ++core.traceSeq,
        at,
        context,
        ...meta?.sourceContext ? { sourceContext: meta.sourceContext } : {},
        ...meta?.scope ? { scope: meta.scope } : {},
        ...meta?.mountGeneration !== void 0 ? { mountGeneration: meta.mountGeneration } : {},
        type,
        payload: cloneSnapshot(payload)
      });
      if (core.flightTrace.length > maxTrace) {
        core.flightTrace.shift();
      }
    }
  };
  core.rootScope = new ScopeNode(core, null, "", "");
  return core.rootScope.api;
}
function createContextRuntime(spec, opts) {
  if (opts.group && opts.clock) {
    throw new Error(
      `[${spec.name}] Pass either 'group' or 'clock', not both (MachineGroup owns the shared clock)`
    );
  }
  const clock = opts.group?.clock ?? opts.clock ?? realClock;
  const ports = opts.ports ?? {};
  const kernels = opts.kernels ?? {};
  const bus = opts.group?.bus ?? createContextBus();
  const pure = asRecord(opts.pure);
  const commandSet = /* @__PURE__ */ new Set();
  const commandRunners = /* @__PURE__ */ new Map();
  const commandGuards = /* @__PURE__ */ new Map();
  const commandsTable = asRecord(opts.commands);
  for (const cmd of spec.commands ?? []) {
    commandSet.add(cmd.name);
    const fn = commandsTable[cmd.name];
    if (typeof fn === "function") {
      commandRunners.set(cmd.name, fn);
    }
    if (cmd.guard) {
      commandGuards.set(cmd.name, cmd.guard);
    }
  }
  const scheduleNotify = (fn) => {
    if (opts.group) {
      opts.group.deferNotify(fn);
    } else {
      fn();
    }
  };
  const io = asRecord(opts.io);
  const enforceProperties = opts.enforceProperties ?? false;
  const hasProperties = enforceProperties && spec.machines.some((m) => m.properties.length > 0);
  const MAX_RECENT_EVENTS = 50;
  const recentEventsRing = new Array(MAX_RECENT_EVENTS);
  let recentEventsWrite = 0;
  let recentEventsCount = 0;
  let disposed = false;
  let seq = 0;
  let pubSeq = 0;
  let stateEpoch = 0;
  let commitRevision = 1;
  let lastStep = null;
  let boundInstanceKey = opts.instanceKey ?? spec.name;
  let mountGeneration = 1;
  let nextActivationId = 1;
  let nextLaunchId = 1;
  let nextHandleId = 1;
  let pendingPublications = null;
  const emitBusFact = (fact, payload) => {
    const meta = Object.freeze({
      sourceContext: spec.name,
      sourceInstance: boundInstanceKey,
      mountGeneration,
      seq: ++pubSeq
    });
    if (pendingPublications !== null) {
      pendingPublications.push({ fact, payload, meta });
    } else {
      bus.publish(fact, payload, meta);
    }
  };
  const machineMap = /* @__PURE__ */ new Map();
  const machineHandledEvents = /* @__PURE__ */ new Map();
  const eventToMachines = /* @__PURE__ */ new Map();
  const contextHandledFacts = /* @__PURE__ */ new Set();
  const triggerToEffects = /* @__PURE__ */ new Map();
  for (const eff of spec.effects) {
    for (const tr of eff.triggers) {
      let list = triggerToEffects.get(tr);
      if (!list) {
        list = [];
        triggerToEffects.set(tr, list);
      }
      list.push(eff);
      if (!tr.startsWith("enter:")) contextHandledFacts.add(tr);
    }
  }
  const autoPruneMachines = [];
  const machineData = /* @__PURE__ */ new Map();
  const instances = /* @__PURE__ */ new Map();
  const machineStateSnaps = /* @__PURE__ */ new Map();
  const machineDataSnaps = /* @__PURE__ */ new Map();
  for (const m of spec.machines) {
    machineMap.set(m.name, m);
    const handled = /* @__PURE__ */ new Set();
    for (const t of m.rootTransitions) {
      for (const ev of t.events) handled.add(ev);
    }
    for (const smeta of Object.values(m.states)) {
      for (const t of smeta.transitions) {
        for (const ev of t.events) handled.add(ev);
      }
    }
    for (const eff of spec.effects) {
      const targetM = eff.inMachine ?? spec.machines[0]?.name;
      if (targetM === m.name) {
        for (const tr of eff.triggers) {
          if (!tr.startsWith("enter:")) handled.add(tr);
        }
      }
    }
    machineHandledEvents.set(m.name, handled);
    for (const ev of handled) {
      contextHandledFacts.add(ev);
      let list = eventToMachines.get(ev);
      if (!list) {
        list = [];
        eventToMachines.set(ev, list);
      }
      list.push(m);
    }
    if (m.eachKey && m.autoPrune && m.initialState) {
      const initChain = descendToLeaf(m, m.initialState);
      const initLeaf = initChain[initChain.length - 1];
      if (initLeaf) autoPruneMachines.push({ mspec: m, initLeaf });
    }
    const defaults = m.dataDefaults();
    if (opts.initialData) {
      const initSrc = asRecord(opts.initialData[m.name]);
      for (const [k, v] of Object.entries(initSrc)) {
        if (v !== void 0) defaults[k] = v;
      }
    }
    machineData.set(m.name, defaults);
    instances.set(m.name, /* @__PURE__ */ new Map());
  }
  const activeEffects = /* @__PURE__ */ new Map();
  const effectQueues = /* @__PURE__ */ new Map();
  const activeResources = /* @__PURE__ */ new Map();
  const propertyTriggerCount = /* @__PURE__ */ new Map();
  for (const m of spec.machines) {
    for (const name of m.properties) propertyTriggerCount.set(name, 0);
  }
  const queue = [];
  let draining = false;
  const unsubBus = bus.subscribe((fact, payload) => {
    if (!contextHandledFacts.has(fact)) return;
    enqueue(fact, payload);
  });
  function pureForMachine(machineName) {
    return asRecord(pure[machineName]);
  }
  function projectState(inst) {
    const leaf = inst.stack[inst.stack.length - 1];
    const merged = { state: leaf ? leaf.path : "" };
    for (const node of inst.stack) {
      for (const [k, v] of Object.entries(node.fields)) {
        merged[k] = v;
      }
    }
    return merged;
  }
  function writeBackState(mspec, inst, projected) {
    for (const node of inst.stack) {
      const smeta = mspec.states[node.path];
      if (!smeta) continue;
      for (const f of smeta.ownFields) {
        if (f in projected) {
          node.fields[f] = projected[f];
        }
      }
    }
  }
  function activeNodeFor(inst, statePath) {
    return inst.stack.find((n) => n.path === statePath);
  }
  function isStateActive(inst, scopeState) {
    if (!scopeState) return 0;
    const node = activeNodeFor(inst, scopeState);
    return node ? node.activationId : null;
  }
  function refreshMachineSnap(m, changedKeys) {
    const mInsts = instances.get(m.name);
    if (m.eachKey) {
      const prev = machineStateSnaps.get(m.name);
      if (changedKeys && prev) {
        const rec = { ...prev };
        for (const k of changedKeys) {
          const inst = mInsts.get(k);
          if (inst) {
            rec[k] = projectState(inst);
          } else {
            delete rec[k];
          }
        }
        machineStateSnaps.set(m.name, rec);
      } else {
        const rec = {};
        for (const [k, inst] of mInsts.entries()) {
          rec[k] = projectState(inst);
        }
        machineStateSnaps.set(m.name, rec);
      }
    } else {
      const inst = mInsts.get("__singleton__");
      machineStateSnaps.set(m.name, inst ? projectState(inst) : {});
    }
    machineDataSnaps.set(m.name, { ...machineData.get(m.name) ?? {} });
  }
  function assembleSnapshot() {
    const out = {};
    for (const m of spec.machines) {
      out[m.name] = machineStateSnaps.get(m.name) ?? {};
      out[`${m.name}Data`] = machineDataSnaps.get(m.name) ?? {};
    }
    return out;
  }
  function propertySnapshot(type, fence) {
    const out = {};
    const isTimer = type.startsWith("after:");
    for (const m of spec.machines) {
      const couldStep = (!fence?.machineName || fence.machineName === m.name) && (isTimer || (machineHandledEvents.get(m.name)?.has(type) ?? false) || Boolean(m.eachKey && m.autoPrune));
      if (!couldStep) {
        out[m.name] = machineStateSnaps.get(m.name) ?? {};
        out[`${m.name}Data`] = machineDataSnaps.get(m.name) ?? {};
        continue;
      }
      const mInsts = instances.get(m.name);
      if (m.eachKey) {
        const rec = {};
        for (const [k, inst] of mInsts.entries()) {
          rec[k] = cloneSnapshot(projectState(inst));
        }
        out[m.name] = rec;
      } else {
        const inst = mInsts.get("__singleton__");
        out[m.name] = inst ? cloneSnapshot(projectState(inst)) : {};
      }
      out[`${m.name}Data`] = cloneSnapshot(machineData.get(m.name) ?? {});
    }
    return out;
  }
  function isFenceValid(fence) {
    if (!fence) return true;
    if (fence.activationId !== void 0) {
      const mInsts = fence.machineName ? instances.get(fence.machineName) : void 0;
      const inst = mInsts && fence.instanceKey ? mInsts.get(fence.instanceKey) : void 0;
      if (!inst || !inst.stack.some((n) => n.activationId === fence.activationId)) {
        return false;
      }
    }
    if (fence.launchId !== void 0 && !activeEffects.has(fence.launchId)) return false;
    if (fence.handleId !== void 0) {
      let alive = false;
      for (const r of activeResources.values()) {
        if (r.handleId === fence.handleId && !r.revoked) {
          alive = true;
          break;
        }
      }
      if (!alive) return false;
    }
    return true;
  }
  function enqueue(type, payload, fence) {
    if (disposed) return;
    queue.push({ type, payload, fence });
    if (draining) return;
    const drainQueue = () => {
      draining = true;
      try {
        while (!disposed && queue.length > 0) {
          const item = queue.shift();
          if (!isFenceValid(item.fence)) {
            lastStep = Object.freeze({
              outcome: "ignored_stale",
              commitRevision,
              stateEpoch,
              dirtyViews: Object.freeze([])
            });
            continue;
          }
          processEvent(item.type, item.payload, item.fence);
        }
      } finally {
        draining = false;
      }
    };
    if (opts.group) {
      opts.group.batch(drainQueue);
    } else {
      drainQueue();
    }
  }
  function cancelNodeTimers(inst, statePath, activationId) {
    const keep = [];
    for (const tm of inst.timers) {
      if (tm.statePath === statePath && tm.activationId === activationId) {
        tm.cancel();
      } else {
        keep.push(tm);
      }
    }
    inst.timers = keep;
  }
  function abortEffectsInNode(machineName, instanceKey, statePath, activationId) {
    for (const [lid, fx] of Array.from(activeEffects.entries())) {
      if (fx.machineName === machineName && fx.instanceKey === instanceKey && fx.scopeState === statePath && fx.activationId === activationId) {
        activeEffects.delete(lid);
        fx.cancelDeadline?.();
        fx.cancelDeadline = void 0;
        if (!fx.settled) {
          fx.controller.abort();
        }
      }
    }
    const prefix = `${JSON.stringify([machineName, instanceKey, statePath, activationId]).slice(0, -1)},`;
    for (const qk of Array.from(effectQueues.keys())) {
      if (qk.startsWith(prefix)) effectQueues.delete(qk);
    }
  }
  function teardownResource(handle) {
    handle.revoked = true;
    handle.controller.abort();
    if (handle.cleanup) {
      const fn = handle.cleanup;
      handle.cleanup = null;
      void Promise.resolve(fn()).catch((err) => {
        console.warn("[machine] resource cleanup failed:", err);
      });
    }
  }
  function abortResourcesInNode(machineName, instanceKey, statePath, activationId) {
    for (const [rk, res] of Array.from(activeResources.entries())) {
      if (res.machineName === machineName && res.instanceKey === instanceKey && res.scopeState === statePath && res.activationId === activationId) {
        activeResources.delete(rk);
        teardownResource(res);
      }
    }
  }
  const viewCache = /* @__PURE__ */ new Map();
  const viewSubscribers = /* @__PURE__ */ new Map();
  const eagerViewSubscribers = /* @__PURE__ */ new Map();
  const viewMetaMap = /* @__PURE__ */ new Map();
  const machineToViews = /* @__PURE__ */ new Map();
  const crossDepToViews = /* @__PURE__ */ new Map();
  function invalidateMachineViews(machineName) {
    const vs = machineToViews.get(machineName);
    if (vs) {
      for (const vname of vs) viewCache.delete(vname);
    }
  }
  for (const v of spec.views) {
    viewMetaMap.set(v.name, v);
    for (const r of v.reads) {
      if (r.kind === "local") {
        const list = machineToViews.get(r.machine) ?? [];
        if (!list.includes(v.name)) list.push(v.name);
        machineToViews.set(r.machine, list);
      } else {
        let vm = crossDepToViews.get(r.context);
        if (!vm) {
          vm = /* @__PURE__ */ new Map();
          crossDepToViews.set(r.context, vm);
        }
        const list = vm.get(r.view) ?? [];
        if (!list.includes(v.name)) list.push(v.name);
        vm.set(r.view, list);
      }
    }
  }
  function evalViewRaw(viewName, params) {
    const vmeta = viewMetaMap.get(viewName);
    if (!vmeta) return null;
    const fn = getHandler(pure.views, viewName);
    if (!fn) return null;
    const isSingleLocal = vmeta.reads.length === 1 && vmeta.reads[0].kind === "local";
    if (!isSingleLocal) {
      const readsObj = {};
      for (const r2 of vmeta.reads) {
        if (r2.kind === "cross") {
          const otherRt = opts.group?.getContext(r2.context);
          if (!otherRt) {
            throw new Error(
              `[${spec.name}] View '${viewName}' reads '${r2.context}/${r2.view}', but context '${r2.context}' is not registered in the same MachineGroup`
            );
          }
          readsObj[`${r2.context}/${r2.view}`] = otherRt.evalView(r2.view);
        } else {
          const mspec2 = machineMap.get(r2.machine);
          if (!mspec2) return null;
          const data2 = machineData.get(r2.machine) ?? {};
          const mInsts2 = instances.get(r2.machine);
          if (mspec2.eachKey) {
            const rec = {};
            for (const [k, inst2] of mInsts2.entries()) {
              rec[k] = projectState(inst2);
            }
            readsObj[r2.machine] = { state: rec, data: data2 };
          } else {
            const inst2 = mInsts2.get("__singleton__");
            if (!inst2) return null;
            if (r2.state && !activeNodeFor(inst2, r2.state)) return null;
            readsObj[r2.machine] = { state: projectState(inst2), data: data2 };
          }
        }
      }
      return params !== void 0 ? callFn(fn, readsObj, params, kernels) : callFn(fn, readsObj, kernels);
    }
    const r = vmeta.reads[0];
    const mspec = machineMap.get(r.machine);
    if (!mspec) return null;
    const data = machineData.get(r.machine) ?? {};
    const mInsts = instances.get(r.machine);
    if (mspec.eachKey) {
      const rec = {};
      for (const [k, inst2] of mInsts.entries()) {
        rec[k] = projectState(inst2);
      }
      return params !== void 0 ? callFn(fn, rec, data, params, kernels) : callFn(fn, rec, data, kernels);
    }
    const inst = mInsts.get("__singleton__");
    if (!inst) return null;
    if (r.state && !activeNodeFor(inst, r.state)) return null;
    return params !== void 0 ? callFn(fn, projectState(inst), data, params, kernels) : callFn(fn, projectState(inst), data, kernels);
  }
  function evalView(viewName, params) {
    if (params !== void 0) {
      return evalViewRaw(viewName, params);
    }
    if (viewCache.has(viewName)) return viewCache.get(viewName);
    const val = evalViewRaw(viewName);
    viewCache.set(viewName, val);
    return val;
  }
  const viewsAccessorObj = {};
  for (const v of spec.views) {
    viewsAccessorObj[v.name] = (params) => evalView(v.name, params);
  }
  const viewsAccessor = Object.freeze(viewsAccessorObj);
  function isGuardAllowed(g) {
    if (!g) return true;
    const val = evalView(g.view);
    if (g.field === void 0) return Boolean(val);
    return isPlainObject(val) ? Boolean(val[g.field]) : false;
  }
  function isCommandAllowed(name) {
    return isGuardAllowed(commandGuards.get(name));
  }
  function isBlockedByInitialGuard(mspec, type) {
    let sawMatch = false;
    if (mspec.initialState) {
      let cur = mspec.initialState;
      while (cur) {
        const sm = mspec.states[cur];
        if (sm) {
          for (const t of sm.transitions) {
            if (!t.events.includes(type)) continue;
            sawMatch = true;
            if (!t.guard || isGuardAllowed(t.guard)) return false;
          }
        }
        cur = sm?.initialChild;
      }
    }
    for (const t of mspec.rootTransitions) {
      if (!t.events.includes(type)) continue;
      sawMatch = true;
      if (!t.guard || isGuardAllowed(t.guard)) return false;
    }
    return sawMatch;
  }
  function reconcileResources(changedMachine) {
    if (spec.resources.length === 0) return;
    const changedViews = changedMachine !== void 0 ? machineToViews.get(changedMachine) : void 0;
    for (const rmeta of spec.resources) {
      const targetMachine = rmeta.inMachine ?? spec.machines[0]?.name ?? null;
      if (changedMachine !== void 0 && targetMachine !== changedMachine && (!rmeta.eachView || !(changedViews?.includes(rmeta.eachView) ?? false))) {
        continue;
      }
      const mspec = targetMachine ? machineMap.get(targetMachine) : void 0;
      const targetInsts = [];
      if (targetMachine && mspec) {
        const mInsts = instances.get(targetMachine);
        for (const inst of mInsts.values()) {
          if (isStateActive(inst, rmeta.inState) !== null) {
            targetInsts.push(inst);
          }
        }
      }
      const desiredEntries = [];
      if (targetInsts.length > 0) {
        for (const inst of targetInsts) {
          const actId = isStateActive(inst, rmeta.inState) ?? 0;
          if (rmeta.eachView) {
            const list = evalViewRaw(rmeta.eachView);
            if (Array.isArray(list)) {
              for (const item of list) {
                const key = resourceKeyOf(item);
                desiredEntries.push({
                  rk: JSON.stringify([rmeta.name, inst.instanceKey, key]),
                  key,
                  item,
                  inst,
                  actId
                });
              }
            }
          } else {
            const key = inst.instanceKey;
            desiredEntries.push({
              rk: JSON.stringify([rmeta.name, inst.instanceKey, "__singleton__"]),
              key,
              item: mspec?.eachKey ? inst.instanceKey : void 0,
              inst,
              actId
            });
          }
        }
      } else if (!rmeta.inState) {
        if (rmeta.eachView) {
          const list = evalViewRaw(rmeta.eachView);
          if (Array.isArray(list)) {
            for (const item of list) {
              const key = resourceKeyOf(item);
              desiredEntries.push({
                rk: JSON.stringify([rmeta.name, "__singleton__", key]),
                key,
                item,
                inst: null,
                actId: 0
              });
            }
          }
        } else {
          desiredEntries.push({
            rk: JSON.stringify([rmeta.name, "__singleton__", "__singleton__"]),
            key: "__singleton__",
            item: void 0,
            inst: null,
            actId: 0
          });
        }
      }
      const desiredKeys = new Set(desiredEntries.map((d) => d.rk));
      for (const [rk, handle] of Array.from(activeResources.entries())) {
        if (handle.resourceName === rmeta.name && !desiredKeys.has(rk)) {
          activeResources.delete(rk);
          teardownResource(handle);
        }
      }
      for (const { rk, key, item, inst, actId } of desiredEntries) {
        if (activeResources.has(rk)) continue;
        const impl = getHandler(io.resources, rmeta.name);
        if (!impl) continue;
        const handleId = nextHandleId++;
        const controller = new AbortController();
        const instKey = inst?.instanceKey ?? "__singleton__";
        const handle = {
          handleId,
          resourceName: rmeta.name,
          key,
          machineName: targetMachine,
          instanceKey: instKey,
          scopeState: rmeta.inState,
          activationId: actId,
          controller,
          revoked: false
        };
        activeResources.set(rk, handle);
        const eachKeyField = mspec?.eachKey ?? null;
        const emit = {};
        for (const em of rmeta.emits) {
          emit[em.name] = (...args) => {
            if (handle.revoked || disposed) return;
            const payload = packArgs(em.fields, args);
            if (rmeta.eachView) payload.key = key;
            if (eachKeyField && instKey !== "__singleton__") payload[eachKeyField] = instKey;
            enqueue(`${rmeta.name}.${em.name}`, payload, { handleId });
          };
        }
        const scopedPorts = {};
        for (const u of rmeta.uses) {
          if (u in ports) scopedPorts[u] = ports[u];
        }
        const ctx = { ...scopedPorts, signal: controller.signal, emit };
        let started;
        try {
          started = callFn(impl, item, ctx);
        } catch (err) {
          if (activeResources.get(rk) === handle) activeResources.delete(rk);
          teardownResource(handle);
          console.warn(`[${spec.name}] resource '${rmeta.name}' threw synchronously:`, err);
          continue;
        }
        if (typeof started === "function") {
          const cleanupFn = started;
          if (handle.revoked || disposed) {
            void Promise.resolve(cleanupFn()).catch((err) => {
              console.warn("[machine] sync resource cleanup failed:", err);
            });
          } else {
            handle.cleanup = cleanupFn;
          }
        } else if (isPromiseLike(started)) {
          void Promise.resolve(started).then((cleanupFn) => {
            if (typeof cleanupFn === "function") {
              const fn = cleanupFn;
              if (handle.revoked || disposed) {
                void Promise.resolve(fn()).catch((err) => {
                  console.warn("[machine] async resource cleanup failed:", err);
                });
              } else {
                handle.cleanup = fn;
              }
            }
          }).catch((err) => {
            if (activeResources.get(rk) === handle) activeResources.delete(rk);
            teardownResource(handle);
            console.warn(`[${spec.name}] resource '${rmeta.name}' rejected:`, err);
          });
        }
      }
    }
  }
  function triggerEffects(triggerKey, evPayload, specificInst) {
    const matchingEffects = triggerToEffects.get(triggerKey);
    if (!matchingEffects) return 0;
    let launched = 0;
    for (const emeta of matchingEffects) {
      if (specificInst) {
        if (emeta.inMachine && emeta.inMachine !== specificInst.machineName) continue;
        const actId = isStateActive(specificInst.inst, emeta.inState);
        if (actId === null) continue;
        if (launchEffect(emeta, evPayload, specificInst.machineName, specificInst.inst, actId)) {
          launched += 1;
        }
        continue;
      }
      let mname = emeta.inMachine;
      if (!mname && triggerKey.startsWith("enter:")) {
        const rest = triggerKey.slice("enter:".length);
        const dot = rest.indexOf(".");
        if (dot > 0) {
          const cand = rest.slice(0, dot);
          if (machineMap.has(cand)) mname = cand;
        }
      }
      mname = mname ?? spec.machines[0]?.name ?? null;
      if (!mname) continue;
      const mspec = machineMap.get(mname);
      const mInsts = instances.get(mname);
      if (mspec?.eachKey) {
        const rawKey = evPayload[mspec.eachKey];
        if (typeof rawKey === "string" || typeof rawKey === "number") {
          const inst = mInsts.get(String(rawKey));
          if (inst) {
            const actId = isStateActive(inst, emeta.inState);
            if (actId !== null && launchEffect(emeta, evPayload, mname, inst, actId)) {
              launched += 1;
            }
          }
        } else {
          for (const inst of mInsts.values()) {
            const actId = isStateActive(inst, emeta.inState);
            if (actId !== null && launchEffect(emeta, evPayload, mname, inst, actId)) {
              launched += 1;
            }
          }
        }
      } else {
        const inst = mInsts.get("__singleton__");
        if (!inst) continue;
        const actId = isStateActive(inst, emeta.inState);
        if (actId === null) continue;
        if (launchEffect(emeta, evPayload, mname, inst, actId)) {
          launched += 1;
        }
      }
    }
    return launched;
  }
  function launchEffect(emeta, evPayload, machineName, inst, actId) {
    const impl = getHandler(io.effects, emeta.name);
    if (!impl) return false;
    const scopeState = emeta.inState;
    const instKey = inst.instanceKey;
    const conc = emeta.concurrency;
    const concKey = conc.kind === "leading_by" || conc.kind === "queue_by" ? String(evPayload[conc.field] ?? "") : "__default__";
    if (conc.kind === "latest") {
      for (const [lid, fx] of Array.from(activeEffects.entries())) {
        if (fx.effectName === emeta.name && fx.machineName === machineName && fx.instanceKey === instKey && fx.activationId === actId) {
          activeEffects.delete(lid);
          fx.cancelDeadline?.();
          fx.cancelDeadline = void 0;
          if (!fx.settled) {
            fx.controller.abort();
          }
        }
      }
    } else if (conc.kind === "leading" || conc.kind === "leading_by") {
      for (const fx of activeEffects.values()) {
        if (!fx.settled && fx.effectName === emeta.name && fx.machineName === machineName && fx.instanceKey === instKey && fx.activationId === actId && fx.concKey === concKey) {
          return false;
        }
      }
    } else if (conc.kind === "queue_by") {
      const qKey = JSON.stringify([machineName, instKey, scopeState ?? "", actId, emeta.name, concKey]);
      const busy = (effectQueues.get(qKey)?.length ?? 0) > 0 || Array.from(activeEffects.values()).some(
        (fx) => !fx.settled && fx.effectName === emeta.name && fx.machineName === machineName && fx.instanceKey === instKey && fx.activationId === actId && fx.concKey === concKey
      );
      if (busy) {
        const q = effectQueues.get(qKey) ?? [];
        q.push(() => {
          if (!disposed && instances.get(machineName)?.get(instKey) === inst && isStateActive(inst, scopeState) === actId) {
            runEffectNow(emeta, evPayload, machineName, inst, actId, scopeState, concKey, qKey);
          } else {
            effectQueues.delete(qKey);
          }
        });
        effectQueues.set(qKey, q);
        return true;
      }
      runEffectNow(emeta, evPayload, machineName, inst, actId, scopeState, concKey, qKey);
      return true;
    }
    runEffectNow(emeta, evPayload, machineName, inst, actId, scopeState, concKey, null);
    return true;
  }
  function runEffectNow(emeta, evPayload, machineName, inst, actId, scopeState, concKey, qKey) {
    const impl = getHandler(io.effects, emeta.name);
    if (!impl) return;
    const mspec = machineMap.get(machineName);
    const eachKeyField = mspec?.eachKey ?? null;
    const instKey = inst.instanceKey;
    const launchId = nextLaunchId++;
    const controller = new AbortController();
    const activeEntry = {
      launchId,
      effectName: emeta.name,
      machineName,
      instanceKey: instKey,
      scopeState,
      activationId: actId,
      controller,
      concKey
    };
    activeEffects.set(launchId, activeEntry);
    const drainQueuedNext = () => {
      if (!qKey || disposed) return;
      const stillBusy = Array.from(activeEffects.values()).some(
        (fx) => !fx.settled && fx.effectName === emeta.name && fx.machineName === machineName && fx.instanceKey === instKey && fx.activationId === actId && fx.concKey === concKey
      );
      if (!stillBusy) {
        const q = effectQueues.get(qKey);
        if (q && q.length > 0) {
          const nextRun = q.shift();
          if (q.length === 0) effectQueues.delete(qKey);
          nextRun();
        }
      }
    };
    if (typeof emeta.deadlineMs === "number" && emeta.deadlineMs > 0) {
      const deadlineMs = emeta.deadlineMs;
      activeEntry.cancelDeadline = clock.setTimeout(() => {
        const fx = activeEffects.get(launchId);
        if (!fx || fx.settled || disposed) return;
        fx.settled = true;
        fx.cancelDeadline = void 0;
        fx.controller.abort();
        const payload = emeta.failFields.length > 0 ? packArgs(emeta.failFields, [
          `effect '${emeta.name}' timed out after ${deadlineMs}ms`
        ]) : {};
        if (eachKeyField && instKey !== "__singleton__") payload[eachKeyField] = instKey;
        try {
          enqueue(`${emeta.name}.fail`, payload, { launchId });
        } finally {
          activeEffects.delete(launchId);
          drainQueuedNext();
        }
      }, deadlineMs);
    }
    const emit = {};
    for (const em of emeta.emits) {
      emit[em.name] = (...args) => {
        const fx = activeEffects.get(launchId);
        if (!fx || fx.settled || disposed) return;
        const payload = packArgs(em.fields, args);
        if (eachKeyField && instKey !== "__singleton__") payload[eachKeyField] = instKey;
        enqueue(`${emeta.name}.${em.name}`, payload, { launchId });
      };
    }
    const scopedPorts = {};
    for (const u of emeta.uses) {
      if (u in ports) scopedPorts[u] = ports[u];
    }
    const effectData = emeta.inMachine || spec.machines.length <= 1 ? { ...machineData.get(machineName) ?? {} } : Object.fromEntries(spec.machines.map((m) => [m.name, { ...machineData.get(m.name) ?? {} }]));
    const ctx = {
      ...scopedPorts,
      signal: controller.signal,
      data: effectData,
      ok: (...args) => ({ __effect: emeta.name, __kind: "ok", args }),
      fail: (...args) => ({ __effect: emeta.name, __kind: "fail", args }),
      emit
    };
    const arg = emeta.triggers.some((t) => t.startsWith("enter:")) && Object.keys(evPayload).length === 0 ? {
      ...projectState(inst),
      ...eachKeyField && instKey !== "__singleton__" ? { [eachKeyField]: instKey } : {}
    } : evPayload;
    let started;
    try {
      started = callFn(impl, arg, ctx);
    } catch (err) {
      started = Promise.reject(err);
    }
    void Promise.resolve(started).then(
      (raw) => {
        const fx = activeEffects.get(launchId);
        if (!fx || fx.settled || disposed) return;
        fx.settled = true;
        fx.cancelDeadline?.();
        fx.cancelDeadline = void 0;
        const res = isPlainObject(raw) ? raw : null;
        if (res && res.__effect !== emeta.name) {
          throw new Error(`[${spec.name}] Effect '${emeta.name}' returned foreign result from '${res.__effect}'`);
        }
        const isOk = res?.__kind === "ok";
        const payload = isOk ? packArgs(emeta.okFields, res.args) : packArgs(emeta.failFields, res?.args ?? ["effect failed"]);
        if (eachKeyField && instKey !== "__singleton__") payload[eachKeyField] = instKey;
        const evName = isOk ? `${emeta.name}.ok` : `${emeta.name}.fail`;
        enqueue(evName, payload, { launchId });
      },
      (err) => {
        const fx = activeEffects.get(launchId);
        if (!fx || fx.settled || disposed) return;
        fx.settled = true;
        fx.cancelDeadline?.();
        fx.cancelDeadline = void 0;
        const msg = err instanceof Error ? err.message : String(err);
        const payload = packArgs(emeta.failFields, [msg]);
        if (eachKeyField && instKey !== "__singleton__") payload[eachKeyField] = instKey;
        enqueue(`${emeta.name}.fail`, payload, { launchId });
      }
    ).finally(() => {
      const fx = activeEffects.get(launchId);
      if (fx) {
        fx.cancelDeadline?.();
        fx.cancelDeadline = void 0;
        activeEffects.delete(launchId);
      }
      drainQueuedNext();
    });
  }
  function exitStackTo(mspec, inst, targetDepth) {
    while (inst.stack.length > targetDepth) {
      const node = inst.stack[inst.stack.length - 1];
      const smeta = mspec.states[node.path];
      cancelNodeTimers(inst, node.path, node.activationId);
      abortEffectsInNode(mspec.name, inst.instanceKey, node.path, node.activationId);
      abortResourcesInNode(mspec.name, inst.instanceKey, node.path, node.activationId);
      if (smeta && smeta.onExitPub.length > 0) {
        const projected = projectState(inst);
        for (const pub of smeta.onExitPub) {
          const payload = {};
          for (const a of pub.args) payload[a] = projected[a];
          if (mspec.eachKey && inst.instanceKey !== "__singleton__") {
            payload[mspec.eachKey] = inst.instanceKey;
          }
          emitBusFact(pub.fact, payload);
        }
      }
      inst.stack.pop();
    }
  }
  function enterNodes(mspec, inst, chain, startIdx, inputFields) {
    const mpure = pureForMachine(mspec.name);
    const data = machineData.get(mspec.name) ?? {};
    const entered = [];
    for (let i = startIdx; i < chain.length; i++) {
      const path = chain[i];
      const smeta = mspec.states[path];
      if (!smeta) continue;
      const defaults = smeta.defaults();
      const ownFields = { ...defaults };
      for (const f of smeta.ownFields) {
        if (f in inputFields) ownFields[f] = inputFields[f];
      }
      const actId = nextActivationId++;
      inst.stack.push({ path, activationId: actId, fields: ownFields });
      entered.push({ path, actId });
      const projected = projectState(inst);
      if (smeta.onEnterSet && smeta.onEnterSet.length > 0) {
        const dataUpdates = [];
        for (const a of smeta.onEnterSet) {
          const val = evalSetAssignValue(a, {}, projected, data);
          if (a.target === "state") {
            projected[a.field] = val;
          } else {
            dataUpdates.push([a.field, val]);
          }
        }
        for (const [k, v] of dataUpdates) data[k] = v;
        writeBackState(mspec, inst, projected);
      }
      for (const hname of smeta.onEnterHooks) {
        const hfn = getHandler(mpure.hooks, hname);
        if (hfn) {
          callFn(hfn, projected, data, kernels);
          writeBackState(mspec, inst, projected);
        }
      }
      for (const pub of smeta.onEnterPub) {
        const payload = {};
        for (const a of pub.args) payload[a] = projected[a];
        if (mspec.eachKey && inst.instanceKey !== "__singleton__") {
          payload[mspec.eachKey] = inst.instanceKey;
        }
        emitBusFact(pub.fact, payload);
      }
      for (const tm of smeta.timers) {
        let ms = null;
        if (tm.delay.kind === "fixed") {
          ms = tm.delay.ms;
        } else {
          const fn = getHandler(mpure.timers, tm.delay.fnName);
          if (fn) {
            const raw = callFn(fn, projectState(inst), data, kernels);
            if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
              ms = raw;
            }
          }
        }
        if (ms !== null) {
          const cancel = clock.setTimeout(() => {
            const p = {};
            if (mspec.eachKey && inst.instanceKey !== "__singleton__") {
              p[mspec.eachKey] = inst.instanceKey;
            }
            enqueue(tm.key, p, {
              machineName: mspec.name,
              instanceKey: inst.instanceKey,
              activationId: actId
            });
          }, ms);
          inst.timers.push({ statePath: path, activationId: actId, cancel });
        }
      }
    }
    for (const { path } of entered) {
      triggerEffects(`enter:${path}`, {}, { machineName: mspec.name, inst });
      triggerEffects(`enter:${mspec.name}.${path}`, {}, { machineName: mspec.name, inst });
    }
  }
  function transitionInstance(mspec, inst, targetPath, fields) {
    const targetChain = descendToLeaf(mspec, targetPath);
    const curChain = inst.stack.map((n) => n.path);
    let lca = 0;
    const selfIdx = curChain.indexOf(targetPath);
    if (selfIdx !== -1) {
      lca = selfIdx;
    } else {
      while (lca < curChain.length && lca < targetChain.length && curChain[lca] === targetChain[lca]) {
        lca++;
      }
    }
    const pathChanged = curChain.length !== targetChain.length || curChain.some((p, idx) => p !== targetChain[idx]);
    exitStackTo(mspec, inst, lca);
    enterNodes(mspec, inst, targetChain, lca, fields);
    if (pathChanged) {
      stateEpoch += 1;
    }
    invalidateMachineViews(mspec.name);
    reconcileResources(mspec.name);
  }
  function bootstrapInstance(mspec, instanceKey) {
    const inst = {
      machineName: mspec.name,
      instanceKey,
      stack: [],
      timers: []
    };
    instances.get(mspec.name).set(instanceKey, inst);
    if (mspec.eachKey) {
      stateEpoch += 1;
    }
    if (mspec.initialState) {
      const chain = descendToLeaf(mspec, mspec.initialState);
      enterNodes(mspec, inst, chain, 0, {});
    }
    return inst;
  }
  function makeNextBuilders(allowedTargets) {
    const next2 = {};
    for (const t of allowedTargets) {
      if (t === "stay") {
        next2.stay = () => ({ __target: "stay" });
      } else {
        const fn = (fields = {}) => ({ __target: t, fields });
        next2[t] = fn;
        const leaf = t.includes(".") ? t.slice(t.lastIndexOf(".") + 1) : t;
        if (!(leaf in next2)) next2[leaf] = fn;
      }
    }
    return next2;
  }
  function parseDecision(raw, allowedTargets) {
    if (!isPlainObject(raw) || typeof raw.__target !== "string") return null;
    if (!allowedTargets.includes(raw.__target)) {
      throw new Error(
        `[${spec.name}] Undeclared transition target '${raw.__target}' (allowed: ${allowedTargets.join(", ")})`
      );
    }
    return {
      __target: raw.__target,
      fields: isPlainObject(raw.fields) ? raw.fields : {}
    };
  }
  function checkProperties(before, after, ev) {
    if (!enforceProperties) return;
    for (const m of spec.machines) {
      const mpure = pureForMachine(m.name);
      for (const propName of m.properties) {
        const fn = getHandler(mpure.properties, propName);
        if (!fn) continue;
        const result = callFn(fn, before, after, ev, kernels);
        if (result === false) {
          throw new Error(`[${spec.name}] Property violated: "${propName}" on event "${String(ev.type)}"`);
        }
        if (result === true) {
          propertyTriggerCount.set(propName, (propertyTriggerCount.get(propName) ?? 0) + 1);
        }
      }
    }
  }
  function resolveAutoBind(autoBind, fallbackTarget, payload, prevProjected) {
    if (!autoBind) {
      return { __target: fallbackTarget, fields: payload };
    }
    if (autoBind.target === "stay") {
      return { __target: "stay" };
    }
    const fields = {};
    for (const arg of autoBind.args) {
      fields[arg] = arg in payload ? payload[arg] : prevProjected[arg];
    }
    return { __target: autoBind.target, fields };
  }
  function evalSetAssignValue(a, payload, prevProjected, data) {
    if (a.kind === "lit") return a.value();
    if (a.kind === "ev") return payload[a.source];
    if (a.kind === "state") return prevProjected[a.source];
    return data[a.source];
  }
  function applySetToDecision(dec, assigns, payload, prevProjected, data) {
    if (!assigns || assigns.length === 0) return dec;
    const fields = { ...dec.fields ?? {} };
    const dataUpdates = [];
    for (const a of assigns) {
      const val = evalSetAssignValue(a, payload, prevProjected, data);
      if (a.target === "state") {
        fields[a.field] = val;
      } else {
        dataUpdates.push([a.field, val]);
      }
    }
    for (const [k, v] of dataUpdates) {
      data[k] = v;
    }
    return { __target: dec.__target, fields };
  }
  function stepMachineInstance(mspec, inst, type, payload, stamped, fence) {
    const mpure = pureForMachine(mspec.name);
    const data = machineData.get(mspec.name) ?? {};
    const prevProjected = projectState(inst);
    if (fence?.activationId !== void 0 && type.startsWith("after:")) {
      const node = inst.stack.find((n) => n.activationId === fence.activationId);
      const smeta = node ? mspec.states[node.path] : void 0;
      const timer = smeta?.timers.find((t) => t.key === type);
      if (node && timer) {
        const handler = getHandler(mpure[node.path], type);
        const next2 = makeNextBuilders(timer.targets);
        const projected = projectState(inst);
        const raw = handler ? callFn(handler, projected, stamped, next2, data, kernels) : applySetToDecision(
          resolveAutoBind(timer.autoBind, timer.targets[0], payload, prevProjected),
          timer.set,
          payload,
          prevProjected,
          data
        );
        const res = parseDecision(raw, timer.targets);
        if (res && res.__target !== "stay") {
          transitionInstance(mspec, inst, res.__target, res.fields ?? {});
          return "transition";
        }
        if (handler) {
          writeBackState(mspec, inst, projected);
        } else if (res?.fields && Object.keys(res.fields).length > 0) {
          writeBackState(mspec, inst, { ...projected, ...res.fields });
        }
        invalidateMachineViews(mspec.name);
        reconcileResources(mspec.name);
        return "stay";
      }
      return "rejected";
    }
    let matched;
    let scopeKey = "root";
    for (let i = inst.stack.length - 1; i >= 0; i--) {
      const p = inst.stack[i].path;
      const smeta = mspec.states[p];
      const found = smeta?.transitions.find((t) => t.events.includes(type) && isGuardAllowed(t.guard));
      if (found) {
        matched = found;
        scopeKey = p;
        break;
      }
    }
    if (!matched) {
      matched = mspec.rootTransitions.find((t) => t.events.includes(type) && isGuardAllowed(t.guard));
      scopeKey = "root";
    }
    if (matched) {
      const handler = getHandler(mpure[scopeKey], type);
      if (matched.targets.length === 0) {
        const projected2 = projectState(inst);
        if (handler) {
          callFn(handler, projected2, stamped, data, kernels);
          writeBackState(mspec, inst, projected2);
        } else if (matched.set && matched.set.length > 0) {
          const dataUpdates = [];
          for (const a of matched.set) {
            const val = evalSetAssignValue(a, payload, prevProjected, data);
            if (a.target === "state") {
              projected2[a.field] = val;
            } else {
              dataUpdates.push([a.field, val]);
            }
          }
          for (const [k, v] of dataUpdates) {
            data[k] = v;
          }
          writeBackState(mspec, inst, projected2);
        }
        invalidateMachineViews(mspec.name);
        reconcileResources(mspec.name);
        return "stay";
      }
      const next2 = makeNextBuilders(matched.targets);
      const projected = projectState(inst);
      const raw = handler ? callFn(handler, projected, stamped, next2, data, kernels) : applySetToDecision(
        resolveAutoBind(matched.autoBind, matched.targets[0], payload, prevProjected),
        matched.set,
        payload,
        prevProjected,
        data
      );
      const res = parseDecision(raw, matched.targets);
      if (res && res.__target !== "stay") {
        const ep2 = matched.emitPubs.find((x) => x.target === res.__target);
        transitionInstance(mspec, inst, res.__target, res.fields ?? {});
        if (ep2) {
          const p = {};
          for (const a of ep2.args) {
            p[a] = Object.prototype.hasOwnProperty.call(payload, a) ? payload[a] : Object.prototype.hasOwnProperty.call(prevProjected, a) ? prevProjected[a] : data[a];
          }
          if (mspec.eachKey && inst.instanceKey !== "__singleton__") {
            p[mspec.eachKey] = inst.instanceKey;
          }
          emitBusFact(`${spec.name}/${ep2.fact}`, p);
        }
        return "transition";
      }
      if (handler) {
        writeBackState(mspec, inst, projected);
      } else if (res?.fields && Object.keys(res.fields).length > 0) {
        writeBackState(mspec, inst, { ...projected, ...res.fields });
      }
      invalidateMachineViews(mspec.name);
      reconcileResources(mspec.name);
      const ep = matched.emitPubs.find((x) => x.target === "stay");
      if (ep) {
        const curProjected = projectState(inst);
        const p = {};
        for (const a of ep.args) {
          p[a] = Object.prototype.hasOwnProperty.call(payload, a) ? payload[a] : Object.prototype.hasOwnProperty.call(curProjected, a) ? curProjected[a] : data[a];
        }
        if (mspec.eachKey && inst.instanceKey !== "__singleton__") {
          p[mspec.eachKey] = inst.instanceKey;
        }
        emitBusFact(`${spec.name}/${ep.fact}`, p);
      }
      return "stay";
    }
    return "rejected";
  }
  function processEvent(type, payload, fence) {
    const before = hasProperties ? propertySnapshot(type, fence) : null;
    const rollback = hasProperties ? {
      stateEpoch,
      commitRevision,
      cachedSnapshot,
      machineData: new Map(
        Array.from(machineData.entries()).map(([k, v]) => [k, cloneSnapshot(v)])
      ),
      stacks: new Map(
        Array.from(instances.entries()).map(([mName, mInsts]) => [
          mName,
          new Map(
            Array.from(mInsts.entries()).map(([iKey, inst]) => [
              iKey,
              inst.stack.map((node) => ({
                path: node.path,
                activationId: node.activationId,
                fields: cloneSnapshot(node.fields)
              }))
            ])
          )
        ])
      )
    } : null;
    const stamped = { ...payload, type, $id: `${spec.name}-${++seq}`, $at: clock.now() };
    recentEventsRing[recentEventsWrite] = { at: stamped.$at, type };
    recentEventsWrite = (recentEventsWrite + 1) % MAX_RECENT_EVENTS;
    if (recentEventsCount < MAX_RECENT_EVENTS) recentEventsCount += 1;
    if (opts.group) {
      opts.group.recordEvent(boundInstanceKey, stamped.$at, type, payload, {
        sourceContext: spec.name,
        mountGeneration
      });
    }
    const dirtyMachines = /* @__PURE__ */ new Set();
    let commandRan = false;
    let anyTransition = false;
    let anyStay = false;
    let effectsTriggered = 0;
    let dirtyKeyedKeys = null;
    const markKeyDirty = (mname, key) => {
      dirtyMachines.add(mname);
      if (!dirtyKeyedKeys) dirtyKeyedKeys = /* @__PURE__ */ new Map();
      let set = dirtyKeyedKeys.get(mname);
      if (!set) {
        set = /* @__PURE__ */ new Set();
        dirtyKeyedKeys.set(mname, set);
      }
      set.add(key);
    };
    const getDirtyKeys = (mname) => dirtyKeyedKeys?.get(mname);
    const prevPendingPubs = pendingPublications;
    const localPendingPubs = [];
    pendingPublications = localPendingPubs;
    let after = cachedSnapshot;
    const dirtyViews = /* @__PURE__ */ new Set();
    let stepOutcome = "rejected_illegal";
    try {
      const isTimer = type.startsWith("after:");
      if (!isTimer && commandSet.has(type)) {
        if (isCommandAllowed(type)) {
          const run = commandRunners.get(type);
          if (!run) {
            throw new Error(`[${spec.name}] Missing command handler '${type}'`);
          }
          commandRan = true;
          callFn(run, stamped, viewsAccessor);
        }
        if (disposed) return;
      }
      const candidateMachines = isTimer ? fence?.machineName ? (() => {
        const m = machineMap.get(fence.machineName);
        return m ? [m] : [];
      })() : spec.machines : eventToMachines.get(type) ?? [];
      for (const mspec of candidateMachines) {
        if (fence?.machineName && fence.machineName !== mspec.name) continue;
        const mInsts = instances.get(mspec.name);
        if (mspec.eachKey) {
          const rawKey = payload[mspec.eachKey];
          if (typeof rawKey === "string" || typeof rawKey === "number") {
            const k = String(rawKey);
            const existing = mInsts.get(k);
            if (!existing && !machineHandledEvents.get(mspec.name)?.has(type)) {
              continue;
            }
            if (!existing && !isTimer && isBlockedByInitialGuard(mspec, type)) {
              continue;
            }
            const inst = existing ?? bootstrapInstance(mspec, k);
            if (!existing) markKeyDirty(mspec.name, k);
            const res = stepMachineInstance(mspec, inst, type, payload, stamped, fence);
            if (res !== "rejected") {
              markKeyDirty(mspec.name, k);
              if (res === "transition") anyTransition = true;
              else anyStay = true;
            }
          } else {
            for (const inst of Array.from(mInsts.values())) {
              const res = stepMachineInstance(mspec, inst, type, payload, stamped, fence);
              if (res !== "rejected") {
                markKeyDirty(mspec.name, inst.instanceKey);
                if (res === "transition") anyTransition = true;
                else anyStay = true;
              }
            }
          }
        } else {
          const inst = mInsts.get("__singleton__");
          if (inst) {
            const res = stepMachineInstance(mspec, inst, type, payload, stamped, fence);
            if (res !== "rejected") {
              dirtyMachines.add(mspec.name);
              if (res === "transition") anyTransition = true;
              else anyStay = true;
            }
          }
        }
      }
      if (!isTimer) {
        effectsTriggered = triggerEffects(type, payload);
      }
      if (autoPruneMachines.length > 0) {
        for (const { mspec, initLeaf } of autoPruneMachines) {
          const mInsts = instances.get(mspec.name);
          if (mInsts.size === 0) continue;
          for (const [k, inst] of mInsts) {
            const curLeaf = inst.stack[inst.stack.length - 1]?.path;
            if (curLeaf !== initLeaf || inst.timers.length > 0) continue;
            let hasFx = false;
            for (const fx of activeEffects.values()) {
              if (fx.machineName === mspec.name && fx.instanceKey === k) {
                hasFx = true;
                break;
              }
            }
            if (hasFx) continue;
            let hasRes = false;
            for (const r of activeResources.values()) {
              if (r.machineName === mspec.name && r.instanceKey === k) {
                hasRes = true;
                break;
              }
            }
            if (hasRes) continue;
            mInsts.delete(k);
            stateEpoch += 1;
            markKeyDirty(mspec.name, k);
          }
        }
      }
      for (const mname of dirtyMachines) {
        const mspec = machineMap.get(mname);
        if (mspec) refreshMachineSnap(mspec, getDirtyKeys(mname));
      }
      after = dirtyMachines.size > 0 ? assembleSnapshot() : cachedSnapshot;
      if (hasProperties && before) {
        try {
          checkProperties(before, after, stamped);
        } catch (err) {
          if (rollback) {
            stateEpoch = rollback.stateEpoch;
            commitRevision = rollback.commitRevision;
            cachedSnapshot = rollback.cachedSnapshot;
            cachedInspection = null;
            for (const [k, v] of rollback.machineData.entries()) {
              machineData.set(k, v);
            }
            for (const [mName, savedInsts] of rollback.stacks.entries()) {
              const mInsts = instances.get(mName);
              if (!mInsts) continue;
              for (const [iKey, inst] of Array.from(mInsts.entries())) {
                const savedStack = savedInsts.get(iKey);
                if (savedStack) {
                  inst.stack = savedStack;
                } else {
                  mInsts.delete(iKey);
                }
              }
              const mspec = machineMap.get(mName);
              if (mspec) refreshMachineSnap(mspec);
            }
            cachedSnapshot = rollback.cachedSnapshot;
            viewCache.clear();
          }
          throw err;
        }
      }
      if (anyTransition) {
        stepOutcome = "accepted_transition";
      } else if (anyStay || commandRan) {
        stepOutcome = "accepted_stay";
      } else if (effectsTriggered > 0) {
        stepOutcome = "accepted_effect_only";
      } else if (dirtyMachines.size > 0) {
        stepOutcome = "accepted_stay";
      }
      if (dirtyMachines.size > 0 || commandRan || effectsTriggered > 0) {
        commitRevision += 1;
      }
      cachedSnapshot = after;
      cachedInspection = null;
      for (const mname of dirtyMachines) {
        const vs = machineToViews.get(mname);
        if (vs) {
          for (const vname of vs) {
            viewCache.delete(vname);
            dirtyViews.add(vname);
          }
        }
      }
    } finally {
      pendingPublications = prevPendingPubs;
    }
    const stepMeta = Object.freeze({
      outcome: stepOutcome,
      commitRevision,
      stateEpoch,
      dirtyViews: Object.freeze(Array.from(dirtyViews))
    });
    lastStep = stepMeta;
    for (const pub of localPendingPubs) {
      if (disposed) break;
      bus.publish(pub.fact, pub.payload, pub.meta);
    }
    if (opts.onEvent) {
      opts.onEvent(stamped, after, stepMeta);
    }
    for (const vname of dirtyViews) {
      const esubs = eagerViewSubscribers.get(vname);
      if (esubs) {
        for (const fn of esubs) fn();
      }
      const vsubs = viewSubscribers.get(vname);
      if (vsubs) {
        for (const fn of vsubs) scheduleNotify(fn);
      }
    }
    if (dirtyMachines.size > 0) {
      for (const fn of subscribers) scheduleNotify(fn);
    }
  }
  const subscribers = /* @__PURE__ */ new Set();
  let groupRegUnsub = null;
  let groupUnregUnsub = null;
  const attachedCrossContexts = /* @__PURE__ */ new Map();
  function detachCrossContext(targetCtxName, targetRt) {
    const depViews = crossDepToViews.get(targetCtxName);
    if (!depViews) return;
    const prev = attachedCrossContexts.get(targetCtxName);
    if (!prev) return;
    if (targetRt && prev.rt !== targetRt) return;
    for (const u of prev.unsubs) u();
    attachedCrossContexts.delete(targetCtxName);
    for (const localViews of depViews.values()) {
      for (const lv of localViews) viewCache.delete(lv);
    }
    if (!disposed) {
      for (const localViews of depViews.values()) {
        for (const lv of localViews) {
          const esubs = eagerViewSubscribers.get(lv);
          if (esubs) {
            for (const fn of esubs) fn();
          }
          const vsubs = viewSubscribers.get(lv);
          if (vsubs) {
            for (const fn of vsubs) scheduleNotify(fn);
          }
        }
      }
      for (const fn of subscribers) scheduleNotify(fn);
    }
  }
  function attachCrossContext(targetCtxName, targetRt) {
    const depViews = crossDepToViews.get(targetCtxName);
    if (!depViews) return;
    const prev = attachedCrossContexts.get(targetCtxName);
    if (prev && prev.rt === targetRt) return;
    if (prev) {
      for (const u of prev.unsubs) u();
      attachedCrossContexts.delete(targetCtxName);
    }
    const unsubs = [];
    for (const [targetView, localViews] of depViews.entries()) {
      const unsub = targetRt.subscribeView(
        targetView,
        () => {
          if (disposed) return;
          for (const lv of localViews) {
            viewCache.delete(lv);
          }
          reconcileResources();
          for (const lv of localViews) {
            const esubs = eagerViewSubscribers.get(lv);
            if (esubs) {
              for (const fn of esubs) fn();
            }
            const vsubs = viewSubscribers.get(lv);
            if (vsubs) {
              for (const fn of vsubs) scheduleNotify(fn);
            }
          }
          for (const fn of subscribers) scheduleNotify(fn);
        },
        { eager: true }
      );
      unsubs.push(unsub);
    }
    attachedCrossContexts.set(targetCtxName, { rt: targetRt, unsubs });
    for (const localViews of depViews.values()) {
      for (const lv of localViews) viewCache.delete(lv);
    }
    if (prev) {
      reconcileResources();
      for (const localViews of depViews.values()) {
        for (const lv of localViews) {
          const esubs = eagerViewSubscribers.get(lv);
          if (esubs) {
            for (const fn of esubs) fn();
          }
          const vsubs = viewSubscribers.get(lv);
          if (vsubs) {
            for (const fn of vsubs) scheduleNotify(fn);
          }
        }
      }
      for (const fn of subscribers) scheduleNotify(fn);
    }
  }
  let cachedSnapshot = {};
  let cachedInspection = null;
  draining = true;
  try {
    for (const m of spec.machines) {
      if (!m.eachKey) {
        bootstrapInstance(m, "__singleton__");
      }
    }
    for (const m of spec.machines) refreshMachineSnap(m);
    cachedSnapshot = assembleSnapshot();
    reconcileResources();
    viewCache.clear();
    for (const m of spec.machines) refreshMachineSnap(m);
    cachedSnapshot = assembleSnapshot();
    cachedInspection = null;
  } finally {
    draining = false;
  }
  if (queue.length > 0 && !disposed) {
    draining = true;
    try {
      while (queue.length > 0 && !disposed) {
        const next2 = queue.shift();
        if (!isFenceValid(next2.fence)) continue;
        processEvent(next2.type, next2.payload, next2.fence);
      }
    } finally {
      draining = false;
    }
  }
  const allowedIn = /* @__PURE__ */ new Set([...spec.inFacts, ...commandSet]);
  let unregisterFromGroup = null;
  const rtInstance = {
    getSnapshot: () => cachedSnapshot,
    subscribe(listener) {
      subscribers.add(listener);
      return () => {
        subscribers.delete(listener);
      };
    },
    subscribeView(viewName, listener, subOpts) {
      const targetMap = subOpts?.eager ? eagerViewSubscribers : viewSubscribers;
      let set = targetMap.get(viewName);
      if (!set) {
        set = /* @__PURE__ */ new Set();
        targetMap.set(viewName, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0) targetMap.delete(viewName);
      };
    },
    dispatch(name, payload = {}) {
      if (!allowedIn.has(name)) {
        throw new Error(`[${spec.name}] Undeclared 'in' fact '${name}'`);
      }
      enqueue(name, payload);
    },
    canAccept(name, key) {
      if (disposed || !allowedIn.has(name)) return false;
      if (commandSet.has(name)) {
        return isCommandAllowed(name);
      }
      for (const mspec of spec.machines) {
        if (mspec.rootTransitions.some((t) => t.events.includes(name) && isGuardAllowed(t.guard))) {
          return true;
        }
        const mInsts = instances.get(mspec.name);
        if (!mInsts) continue;
        if (mspec.eachKey) {
          if (key !== void 0) {
            const inst = mInsts.get(String(key));
            if (inst) {
              for (let i = inst.stack.length - 1; i >= 0; i--) {
                if (mspec.states[inst.stack[i].path]?.transitions.some(
                  (t) => t.events.includes(name) && isGuardAllowed(t.guard)
                )) {
                  return true;
                }
              }
            } else if (mspec.initialState) {
              let cur = mspec.initialState;
              while (cur) {
                const sm = mspec.states[cur];
                if (sm?.transitions.some((t) => t.events.includes(name) && isGuardAllowed(t.guard))) {
                  return true;
                }
                cur = sm?.initialChild;
              }
            }
          } else {
            for (const inst of mInsts.values()) {
              for (let i = inst.stack.length - 1; i >= 0; i--) {
                if (mspec.states[inst.stack[i].path]?.transitions.some(
                  (t) => t.events.includes(name) && isGuardAllowed(t.guard)
                )) {
                  return true;
                }
              }
            }
          }
        } else {
          const inst = mInsts.get("__singleton__");
          if (!inst) continue;
          for (let i = inst.stack.length - 1; i >= 0; i--) {
            if (mspec.states[inst.stack[i].path]?.transitions.some(
              (t) => t.events.includes(name) && isGuardAllowed(t.guard)
            )) {
              return true;
            }
          }
        }
      }
      return false;
    },
    getStateEpoch: () => stateEpoch,
    getCommitRevision: () => commitRevision,
    getLastStep: () => lastStep,
    get instanceKey() {
      return boundInstanceKey;
    },
    get mountGeneration() {
      return mountGeneration;
    },
    evalView,
    inspect() {
      if (cachedInspection !== null) return cachedInspection;
      const timers = [];
      for (const [mName, mInsts] of instances.entries()) {
        for (const [iKey, inst] of mInsts.entries()) {
          for (const tm of inst.timers) {
            timers.push({
              machine: mName,
              instanceKey: iKey,
              statePath: tm.statePath,
              activationId: tm.activationId
            });
          }
        }
      }
      const effects = Array.from(activeEffects.values()).map((fx) => ({
        launchId: fx.launchId,
        effect: fx.effectName,
        scopeState: fx.scopeState,
        instanceKey: fx.instanceKey
      }));
      const resources = Array.from(activeResources.values()).map((r) => ({
        handleId: r.handleId,
        resource: r.resourceName,
        key: r.key,
        scopeState: r.scopeState
      }));
      const recentOut = [];
      const startIdx = recentEventsCount < MAX_RECENT_EVENTS ? 0 : recentEventsWrite;
      for (let i = 0; i < recentEventsCount; i++) {
        const entry = recentEventsRing[(startIdx + i) % MAX_RECENT_EVENTS];
        if (entry) recentOut.push(entry);
      }
      cachedInspection = Object.freeze({
        context: spec.name,
        instanceKey: boundInstanceKey,
        mountGeneration,
        disposed,
        snapshot: cachedSnapshot,
        activeTimers: timers,
        activeEffects: effects,
        activeResources: resources,
        recentEvents: recentOut
      });
      return cachedInspection;
    },
    propertyStats: () => Object.fromEntries(propertyTriggerCount.entries()),
    pruneIdle() {
      let pruned = 0;
      const dirtyMachines = /* @__PURE__ */ new Set();
      for (const mspec of spec.machines) {
        if (!mspec.eachKey || !mspec.initialState) continue;
        const initChain = descendToLeaf(mspec, mspec.initialState);
        const initLeaf = initChain[initChain.length - 1];
        const mInsts = instances.get(mspec.name);
        for (const [k, inst] of Array.from(mInsts.entries())) {
          const curLeaf = inst.stack[inst.stack.length - 1]?.path;
          if (curLeaf !== initLeaf || inst.timers.length > 0) continue;
          const hasFx = Array.from(activeEffects.values()).some(
            (fx) => fx.machineName === mspec.name && fx.instanceKey === k
          );
          if (hasFx) continue;
          const hasRes = Array.from(activeResources.values()).some(
            (r) => r.machineName === mspec.name && r.instanceKey === k
          );
          if (hasRes) continue;
          mInsts.delete(k);
          dirtyMachines.add(mspec.name);
          pruned += 1;
        }
      }
      if (pruned > 0) {
        stateEpoch += 1;
        commitRevision += 1;
        for (const mname of dirtyMachines) {
          const mspec = machineMap.get(mname);
          if (mspec) refreshMachineSnap(mspec);
        }
        cachedSnapshot = assembleSnapshot();
        cachedInspection = null;
        for (const mname of dirtyMachines) {
          const vs = machineToViews.get(mname);
          if (vs) {
            for (const vname of vs) {
              viewCache.delete(vname);
              const vsubs = viewSubscribers.get(vname);
              if (vsubs) {
                for (const fn of vsubs) fn();
              }
            }
          }
        }
        for (const fn of subscribers) fn();
      }
      return pruned;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cachedInspection = null;
      unregisterFromGroup?.();
      unregisterFromGroup = null;
      groupRegUnsub?.();
      groupRegUnsub = null;
      groupUnregUnsub?.();
      groupUnregUnsub = null;
      for (const { unsubs } of attachedCrossContexts.values()) {
        for (const u of unsubs) u();
      }
      attachedCrossContexts.clear();
      subscribers.clear();
      viewSubscribers.clear();
      eagerViewSubscribers.clear();
      viewCache.clear();
      effectQueues.clear();
      queue.length = 0;
      recentEventsRing.fill(void 0);
      recentEventsWrite = 0;
      recentEventsCount = 0;
      unsubBus();
      for (const mInsts of instances.values()) {
        for (const inst of mInsts.values()) {
          for (const tm of inst.timers) tm.cancel();
          inst.timers = [];
        }
      }
      for (const fx of activeEffects.values()) {
        fx.cancelDeadline?.();
        fx.cancelDeadline = void 0;
        if (!fx.settled) {
          fx.controller.abort();
        }
      }
      activeEffects.clear();
      for (const r of activeResources.values()) teardownResource(r);
      activeResources.clear();
    }
  };
  runtimeIdentityBinders.set(rtInstance, (key, gen) => {
    boundInstanceKey = key;
    mountGeneration = gen;
    cachedInspection = null;
  });
  if (opts.group) {
    unregisterFromGroup = opts.group.register(
      spec.name,
      rtInstance,
      opts.instanceKey !== void 0 ? { instanceKey: opts.instanceKey } : void 0
    );
    if (crossDepToViews.size > 0) {
      for (const targetCtxName of crossDepToViews.keys()) {
        const existing = opts.group.getContext(targetCtxName);
        if (existing) attachCrossContext(targetCtxName, existing);
      }
      groupRegUnsub = opts.group.onRegister((regName, regRt) => {
        if (crossDepToViews.has(regName)) {
          attachCrossContext(regName, regRt);
        }
      });
      groupUnregUnsub = opts.group.onUnregister((unregName, unregRt) => {
        if (crossDepToViews.has(unregName)) {
          detachCrossContext(unregName, unregRt);
        }
      });
    }
  }
  return rtInstance;
}

// raw-css:/Users/craig/Developer/fourthplaces/paraglide/packages/overlay/src/pc/tokens.pc.css
var tokens_pc_default = ':root {\n  --pg-bgApp: #0e1014;\n  --pg-bgCanvas: #12151a;\n  --pg-bgSurface: #181b22;\n  --pg-bgSubtle: #14171d;\n  --pg-bgWell: rgba(255, 255, 255, 0.04);\n  --pg-bgWellHover: rgba(255, 255, 255, 0.075);\n  --pg-bgWellActive: rgba(255, 255, 255, 0.11);\n  --pg-bgScrim: rgba(10, 12, 16, 0.42);\n  --pg-bgFrost: rgba(24, 27, 34, 0.94);\n  --pg-cueSurface: #354f6c;\n  --pg-hairline: rgba(255, 255, 255, 0.09);\n  --pg-border: rgba(255, 255, 255, 0.14);\n  --pg-borderStrong: rgba(255, 255, 255, 0.22);\n  --pg-shadowSoft: rgba(0, 0, 0, 0.34);\n  --pg-shadowFloat: rgba(0, 0, 0, 0.46);\n  --pg-inkPrimary: #eceff4;\n  --pg-inkSecondary: #d9dfe7;\n  --pg-inkMuted: #c6cfdc;\n  --pg-inkOnDark: #ffffff;\n  --pg-inkOnSolid: #08090a;\n  --pg-accent: #b2d4fa;\n  --pg-accentSoft: rgba(130, 174, 224, 0.12);\n  --pg-accentBorder: rgba(130, 174, 224, 0.36);\n  --pg-markSolid: #b5452e;\n  --pg-markInk: #e4846e;\n  --pg-markSoft: rgba(228, 132, 110, 0.12);\n  --pg-markBorder: rgba(228, 132, 110, 0.4);\n  --pg-redactFill: #000000;\n  --pg-redactBorder: rgba(236, 239, 244, 0.24);\n  --pg-dotReady: #6ec498;\n  --pg-dotAsk: #e2b870;\n  --pg-dotStrict: #bda3e6;\n  --pg-solidHover: #ffffff;\n  --pg-fontSans: "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;\n  --pg-fontMono: "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace;\n  --pg-fontEditorial: Georgia, "Times New Roman", serif;\n  --pg-textMicro: 13px;\n  --pg-textCaption: 14px;\n  --pg-textBody: 15px;\n  --pg-textTitle: 16px;\n  --pg-textHeading: 19px;\n  --pg-s0: 2px;\n  --pg-s1: 4px;\n  --pg-s2: 6px;\n  --pg-s3: 8px;\n  --pg-s4: 12px;\n  --pg-s5: 16px;\n  --pg-s6: 20px;\n  --pg-s7: 24px;\n  --pg-s8: 32px;\n  --pg-radiusXs: 4px;\n  --pg-radiusSm: 8px;\n  --pg-radiusMd: 12px;\n  --pg-radiusLg: 16px;\n  --pg-radiusPill: 999px;\n  --pg-hitTarget: 44px;\n  --pg-zPin: 2;\n  --pg-zDock: 3;\n  --pg-zNote: 4;\n  --pg-zScrim: 5;\n  --pg-zOverlay: 2147483640;\n}\n\n:root[data-pc-variant~="light"], :host([data-pc-variant~="light"]), [data-pc-variant~="light"] {\n  --pg-bgApp: #f3f1ec;\n  --pg-bgCanvas: #f7f6f2;\n  --pg-bgSurface: #ffffff;\n  --pg-bgSubtle: #f5f3ee;\n  --pg-bgWell: rgba(22, 25, 32, 0.04);\n  --pg-bgWellHover: rgba(22, 25, 32, 0.075);\n  --pg-bgWellActive: rgba(22, 25, 32, 0.11);\n  --pg-bgScrim: rgba(22, 25, 32, 0.22);\n  --pg-bgFrost: rgba(255, 255, 255, 0.94);\n  --pg-cueSurface: #deecfb;\n  --pg-hairline: rgba(22, 25, 32, 0.08);\n  --pg-border: rgba(22, 25, 32, 0.13);\n  --pg-borderStrong: rgba(22, 25, 32, 0.22);\n  --pg-shadowSoft: rgba(22, 25, 32, 0.08);\n  --pg-shadowFloat: rgba(22, 25, 32, 0.14);\n  --pg-inkPrimary: #191c23;\n  --pg-inkSecondary: #393d44;\n  --pg-inkMuted: #44474f;\n  --pg-inkOnDark: #ffffff;\n  --pg-inkOnSolid: #ffffff;\n  --pg-accent: #24558f;\n  --pg-accentSoft: rgba(36, 85, 143, 0.09);\n  --pg-accentBorder: rgba(36, 85, 143, 0.3);\n  --pg-markSolid: #a83c26;\n  --pg-markInk: #a83c26;\n  --pg-markSoft: rgba(168, 60, 38, 0.09);\n  --pg-markBorder: rgba(168, 60, 38, 0.32);\n  --pg-redactFill: #000000;\n  --pg-redactBorder: rgba(25, 28, 35, 0.35);\n  --pg-dotReady: #1e6e45;\n  --pg-dotAsk: #8f5b12;\n  --pg-dotStrict: #5e3b94;\n  --pg-solidHover: #2a2f3b;\n}\n';

// raw-css:/Users/craig/Developer/fourthplaces/paraglide/packages/overlay/src/pc/surfaces.pc.css
var surfaces_pc_default = `:root {
  --pg-bgApp: #0e1014;
  --pg-bgCanvas: #12151a;
  --pg-bgSurface: #181b22;
  --pg-bgSubtle: #14171d;
  --pg-bgWell: rgba(255, 255, 255, 0.04);
  --pg-bgWellHover: rgba(255, 255, 255, 0.075);
  --pg-bgWellActive: rgba(255, 255, 255, 0.11);
  --pg-bgScrim: rgba(10, 12, 16, 0.42);
  --pg-bgFrost: rgba(24, 27, 34, 0.94);
  --pg-cueSurface: #354f6c;
  --pg-hairline: rgba(255, 255, 255, 0.09);
  --pg-border: rgba(255, 255, 255, 0.14);
  --pg-borderStrong: rgba(255, 255, 255, 0.22);
  --pg-shadowSoft: rgba(0, 0, 0, 0.34);
  --pg-shadowFloat: rgba(0, 0, 0, 0.46);
  --pg-inkPrimary: #eceff4;
  --pg-inkSecondary: #d9dfe7;
  --pg-inkMuted: #c6cfdc;
  --pg-inkOnDark: #ffffff;
  --pg-inkOnSolid: #08090a;
  --pg-accent: #b2d4fa;
  --pg-accentSoft: rgba(130, 174, 224, 0.12);
  --pg-accentBorder: rgba(130, 174, 224, 0.36);
  --pg-markSolid: #b5452e;
  --pg-markInk: #e4846e;
  --pg-markSoft: rgba(228, 132, 110, 0.12);
  --pg-markBorder: rgba(228, 132, 110, 0.4);
  --pg-redactFill: #000000;
  --pg-redactBorder: rgba(236, 239, 244, 0.24);
  --pg-dotReady: #6ec498;
  --pg-dotAsk: #e2b870;
  --pg-dotStrict: #bda3e6;
  --pg-solidHover: #ffffff;
  --pg-fontSans: "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
  --pg-fontMono: "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace;
  --pg-fontEditorial: Georgia, "Times New Roman", serif;
  --pg-textMicro: 13px;
  --pg-textCaption: 14px;
  --pg-textBody: 15px;
  --pg-textTitle: 16px;
  --pg-textHeading: 19px;
  --pg-s0: 2px;
  --pg-s1: 4px;
  --pg-s2: 6px;
  --pg-s3: 8px;
  --pg-s4: 12px;
  --pg-s5: 16px;
  --pg-s6: 20px;
  --pg-s7: 24px;
  --pg-s8: 32px;
  --pg-radiusXs: 4px;
  --pg-radiusSm: 8px;
  --pg-radiusMd: 12px;
  --pg-radiusLg: 16px;
  --pg-radiusPill: 999px;
  --pg-hitTarget: 44px;
  --pg-zPin: 2;
  --pg-zDock: 3;
  --pg-zNote: 4;
  --pg-zScrim: 5;
  --pg-zOverlay: 2147483640;
}

:root[data-pc-variant~="light"], :host([data-pc-variant~="light"]), [data-pc-variant~="light"] {
  --pg-bgApp: #f3f1ec;
  --pg-bgCanvas: #f7f6f2;
  --pg-bgSurface: #ffffff;
  --pg-bgSubtle: #f5f3ee;
  --pg-bgWell: rgba(22, 25, 32, 0.04);
  --pg-bgWellHover: rgba(22, 25, 32, 0.075);
  --pg-bgWellActive: rgba(22, 25, 32, 0.11);
  --pg-bgScrim: rgba(22, 25, 32, 0.22);
  --pg-bgFrost: rgba(255, 255, 255, 0.94);
  --pg-cueSurface: #deecfb;
  --pg-hairline: rgba(22, 25, 32, 0.08);
  --pg-border: rgba(22, 25, 32, 0.13);
  --pg-borderStrong: rgba(22, 25, 32, 0.22);
  --pg-shadowSoft: rgba(22, 25, 32, 0.08);
  --pg-shadowFloat: rgba(22, 25, 32, 0.14);
  --pg-inkPrimary: #191c23;
  --pg-inkSecondary: #393d44;
  --pg-inkMuted: #44474f;
  --pg-inkOnDark: #ffffff;
  --pg-inkOnSolid: #ffffff;
  --pg-accent: #24558f;
  --pg-accentSoft: rgba(36, 85, 143, 0.09);
  --pg-accentBorder: rgba(36, 85, 143, 0.3);
  --pg-markSolid: #a83c26;
  --pg-markInk: #a83c26;
  --pg-markSoft: rgba(168, 60, 38, 0.09);
  --pg-markBorder: rgba(168, 60, 38, 0.32);
  --pg-redactFill: #000000;
  --pg-redactBorder: rgba(25, 28, 35, 0.35);
  --pg-dotReady: #1e6e45;
  --pg-dotAsk: #8f5b12;
  --pg-dotStrict: #5e3b94;
  --pg-solidHover: #2a2f3b;
}

._pc_FeedbackComposer_div_ab1fdb75_0 {
  background: var(--pg-bgSurface, #181b22);
  border: 1px solid var(--pg-hairline, rgba(255, 255, 255, 0.09));
  box-sizing: border-box;
  color: var(--pg-inkPrimary, #eceff4);
  display: flex;
  flex-direction: column;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textBody, 15px);
  gap: var(--pg-s5, 16px);
  max-width: 410px;
  overflow: hidden;
  padding: var(--pg-s5, 16px);
  border-radius: var(--pg-radiusLg, 16px);
  box-shadow: 0 8px 28px var(--pg-shadowSoft, rgba(0, 0, 0, 0.34));
  width: 100%;
}

._pc_FeedbackComposer_h2_a580ef21_0 {
  color: var(--pg-inkPrimary, #eceff4);
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textHeading, 19px);
  font-weight: 600;
  line-height: 1.25;
  margin: 0;
}

._pc_FeedbackComposer_textarea_6a8c7b2f_0 {
  background: transparent;
  border: none;
  box-sizing: border-box;
  color: var(--pg-inkPrimary, #eceff4);
  display: block;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textBody, 15px);
  line-height: 1.5;
  margin: 0;
  min-height: 76px;
  outline: none;
  padding: var(--pg-s1, 4px) 0;
  border-radius: var(--pg-radiusXs, 4px);
  resize: none;
  width: 100%;
}

._pc_FeedbackComposer_div_ab1fdb75_0:focus-visible ._pc_FeedbackComposer_textarea_6a8c7b2f_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: 4px;
}

._pc_FeedbackComposer_textarea_6a8c7b2f_0::placeholder {
  color: var(--pg-inkMuted, #c6cfdc);
  opacity: 1;
}

._pc_FeedbackComposer_div_f7f872c7_0 {
  display: flex;
  gap: var(--pg-s3, 8px);
}

._pc_FeedbackComposer_div_ab1fdb75_0.v-strict ._pc_FeedbackComposer_div_f7f872c7_0 {
  display: none;
}

._pc_FeedbackComposer_div_acbd37b1_0 {
  background: var(--pg-bgCanvas, #12151a);
  border: 1px solid var(--pg-border, rgba(255, 255, 255, 0.14));
  box-sizing: border-box;
  flex: 1;
  height: 80px;
  min-width: 0;
  overflow: hidden;
  position: relative;
  border-radius: var(--pg-radiusSm, 8px);
}

._pc_FeedbackComposer_div_205037ba_0 {
  align-items: center;
  background: var(--pg-accentSoft, rgba(130, 174, 224, 0.12));
  border: 1px solid var(--pg-accentBorder, rgba(130, 174, 224, 0.36));
  bottom: var(--pg-s3, 8px);
  box-sizing: border-box;
  color: var(--pg-inkPrimary, #eceff4);
  display: flex;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textMicro, 13px);
  font-weight: 500;
  gap: var(--pg-s1, 4px);
  height: 32px;
  justify-content: center;
  left: var(--pg-s3, 8px);
  position: absolute;
  border-radius: var(--pg-radiusSm, 8px);
  right: var(--pg-s3, 8px);
  white-space: nowrap;
}

._pc_FeedbackComposer_svg_f706edd4_0 {
  display: block;
  flex-shrink: 0;
  height: 14px;
  width: 14px;
}

._pc_FeedbackComposer_span_4c126820_0 {
  align-items: center;
  background: var(--pg-markSolid, #b5452e);
  color: var(--pg-inkOnDark, #ffffff);
  display: flex;
  font-family: var(--pg-fontMono, "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace);
  font-size: var(--pg-textMicro, 13px);
  font-weight: 600;
  height: 20px;
  justify-content: center;
  left: var(--pg-s2, 6px);
  line-height: 1;
  position: absolute;
  border-radius: var(--pg-radiusPill, 999px);
  top: var(--pg-s2, 6px);
  width: 20px;
}

._pc_FeedbackComposer_div_4e381a64_0 {
  background: var(--pg-bgCanvas, #12151a);
  border: 1px solid var(--pg-border, rgba(255, 255, 255, 0.14));
  box-sizing: border-box;
  flex: 1;
  height: 80px;
  min-width: 0;
  overflow: hidden;
  position: relative;
  border-radius: var(--pg-radiusSm, 8px);
}

._pc_CorridorMap_div_55082f3b_0 {
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='760' height='192' viewBox='0 0 760 192'%3E%3Cdefs%3E%3Cpattern id='a' width='30' height='18' patternUnits='userSpaceOnUse' patternTransform='rotate(-4)'%3E%3Cpath d='M1 1h27v15H1z' fill='%23dfdbd2'/%3E%3C/pattern%3E%3Cpattern id='b' width='17' height='17' patternUnits='userSpaceOnUse' patternTransform='rotate(38)'%3E%3Cpath d='M1 1h14v14H1z' fill='%23d6d2c8'/%3E%3C/pattern%3E%3Cpattern id='c' width='34' height='19' patternUnits='userSpaceOnUse' patternTransform='rotate(14)'%3E%3Cpath d='M1 1h31v16H1z' fill='%23dfdbd2'/%3E%3C/pattern%3E%3C/defs%3E%3Cpath d='M0 0h760v192H0z' fill='%23eeebe4'/%3E%3Cpath d='M0 0h760v192H0z' fill='url(%23a)'/%3E%3Cg fill='%23eeebe4'%3E%3Cpath d='M178 0H404L440 60 372 88 206 118 176 60z'/%3E%3Cpath d='M430 0H760V180L690 104 590 122 540 100 500 62z'/%3E%3C/g%3E%3Cpath d='M178 0H404L440 60 372 88 206 118 176 60z' fill='url(%23b)'/%3E%3Cpath d='M430 0H760V180L690 104 590 122 540 100 500 62z' fill='url(%23c)'/%3E%3Cpath transform='rotate(38)' d='M256-152h14v14h-14zM290-152h14v14h-14zM273-169h14v14h-14zM290-203h14v14h-14z' fill='%23bfbbb0'/%3E%3Cg fill='%23d0d2c3' stroke='%23bcbfae' stroke-width='.7'%3E%3Cpath d='M610 44l54-6 10 26-52 8zM420 150l46-5 4 26-46 5zM34 72c30-16 104-8 124 18 10 24-12 44-40 44-34 2-82-4-90-28-4-14-4-28 6-34z'/%3E%3C/g%3E%3Cg fill='%23c2c8c8' stroke='%239fa8a9' stroke-width='.8'%3E%3Cpath d='M50 84c12-10 34-6 38 8 4 16-6 30-20 28-16-2-30-24-18-36zM106 88c12-6 34 0 38 14 2 14-12 24-24 20-14-4-26-28-14-34z'/%3E%3C/g%3E%3Cg fill='none' stroke='%23a9b2b3' stroke-width='.6'%3E%3Cpath d='M55 89c8-6 24-4 27 5 3 11-4 20-13 19-11-2-21-17-14-24zM111 93c8-4 24 1 27 10 1 9-9 16-17 13-10-3-18-19-10-23z'/%3E%3C/g%3E%3Cg fill='none'%3E%3Cpath d='M392-20C410 20 470 30 500 62S540 120 590 122 650 84 690 104 730 170 780 178' stroke='%239fa8a9' stroke-width='28'/%3E%3Cpath d='M392-20C410 20 470 30 500 62S540 120 590 122 650 84 690 104 730 170 780 178' stroke='%23c2c8c8' stroke-width='26.4'/%3E%3Cpath d='M392-20C410 20 470 30 500 62S540 120 590 122 650 84 690 104 730 170 780 178' stroke='%23adb6b7' stroke-width='20'/%3E%3Cpath d='M392-20C410 20 470 30 500 62S540 120 590 122 650 84 690 104 730 170 780 178' stroke='%23c2c8c8' stroke-width='18.8'/%3E%3C/g%3E%3Cellipse cx='454' cy='31' rx='11' ry='3.6' transform='rotate(38 454 31)' fill='%23dfdbd2' stroke='%239fa8a9' stroke-width='.7'/%3E%3Cg fill='none' stroke='%23777b7a' stroke-width='6'%3E%3Cpath d='M408 22L427-4M489 72L511 51.5M590 106V138M683 118L697 90'/%3E%3C/g%3E%3Cg fill='none' stroke='%23f8f6f1' stroke-width='3.6'%3E%3Cpath d='M284 192L427-4M360 192L566 0M590 0V192M646 192L742 0M0 150L548 132M0 62L394 20M622 158L760 146M520 28L760 78'/%3E%3C/g%3E%3Cg fill='none'%3E%3Cpath d='M150-10C160 60 200 150 300 150S470 140 540 200' stroke='%23a8a59b' stroke-width='5'/%3E%3Cpath d='M150-10C160 60 200 150 300 150S470 140 540 200' stroke='%23eeebe4' stroke-width='3'/%3E%3Cpath d='M150-10C160 60 200 150 300 150S470 140 540 200' stroke='%23a8a59b' stroke-width='.7'/%3E%3Cpath d='M380 92C372 130 350 150 344 200' stroke='%23585c60' stroke-width='1.5' stroke-dasharray='5 3'/%3E%3Cpath d='M-10 178C80 174 140 152 210 122S318 104 380 92 470 88 508 56 640 22 770 14' stroke='%23f3f0ea' stroke-width='10'/%3E%3Cpath d='M-10 178C80 174 140 152 210 122S318 104 380 92 470 88 508 56 640 22 770 14' stroke='%23262a30' stroke-width='4.4'/%3E%3C/g%3E%3Cg fill='%23f8f6f1' stroke='%23262a30' stroke-width='2.2'%3E%3Ccircle cx='107.5' cy='159.8' r='4.8'/%3E%3Ccircle cx='210' cy='122' r='4.8'/%3E%3Ccircle cx='298' cy='100.2' r='4.8'/%3E%3Ccircle cx='380' cy='92' r='7.4'/%3E%3Ccircle cx='380' cy='92' r='2.6'/%3E%3Ccircle cx='453' cy='81.5' r='4.8'/%3E%3Ccircle cx='604.5' cy='26' r='4.8'/%3E%3Ccircle cx='696.5' cy='18.3' r='4.8'/%3E%3C/g%3E%3Cg font-family='Georgia,serif' text-anchor='middle' fill='%23262a30' paint-order='stroke' stroke='%23eeebe4' stroke-width='4' stroke-linejoin='round'%3E%3Ctext x='381' y='73' font-size='12' letter-spacing='2'%3ENICOLLET%3C/text%3E%3Ctext x='248' y='62' font-size='13' font-style='italic'%3EDowntown%3C/text%3E%3Ctext transform='translate(526 92) rotate(46)' y='4' font-size='12' font-style='italic' fill='%23374043' stroke='%23c2c8c8' stroke-width='3'%3EMississippi%3C/text%3E%3C/g%3E%3Cg fill='none' stroke='%23262a30' stroke-width='.9'%3E%3Cpath d='M24 40V14M19 22l5-8 5 8M40 36v4h60v-4M70 37v3'/%3E%3C/g%3E%3C/svg%3E");
  background-position: center;
  background-repeat: no-repeat;
  background-size: cover;
  filter: invert(0.98) contrast(0.9);
  height: 192px;
  max-height: 100%;
  width: 100%;
}

._pc_CorridorMap_div_55082f3b_0.v-thumbnail {
  background-position: center -32px;
  background-size: 760px 192px;
  height: 100%;
}

:host([data-pc-variant~="light"]) ._pc_CorridorMap_div_55082f3b_0, [data-pc-variant~="light"] ._pc_CorridorMap_div_55082f3b_0 {
  filter: none;
}

._pc_FeedbackComposer_span_753551b0_0 {
  align-items: center;
  background: var(--pg-markSolid, #b5452e);
  color: var(--pg-inkOnDark, #ffffff);
  display: flex;
  font-family: var(--pg-fontMono, "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace);
  font-size: var(--pg-textMicro, 13px);
  font-weight: 600;
  height: 20px;
  justify-content: center;
  left: var(--pg-s2, 6px);
  line-height: 1;
  position: absolute;
  border-radius: var(--pg-radiusPill, 999px);
  top: var(--pg-s2, 6px);
  width: 20px;
}

._pc_FeedbackComposer_div_a4e5fde4_0 {
  background: var(--pg-bgCanvas, #12151a);
  border: 1px solid var(--pg-border, rgba(255, 255, 255, 0.14));
  box-sizing: border-box;
  flex: 1;
  height: 80px;
  min-width: 0;
  overflow: hidden;
  position: relative;
  border-radius: var(--pg-radiusSm, 8px);
}

._pc_FeedbackComposer_div_f9d3dda4_0 {
  bottom: var(--pg-s3, 8px);
  display: flex;
  flex-direction: column;
  gap: var(--pg-s0, 2px);
  left: var(--pg-s3, 8px);
  position: absolute;
}

._pc_FeedbackComposer_span_db458577_0 {
  color: var(--pg-inkMuted, #c6cfdc);
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textMicro, 13px);
  line-height: 16px;
  white-space: nowrap;
}

._pc_FeedbackComposer_span_862b99ee_0 {
  color: var(--pg-inkMuted, #c6cfdc);
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textMicro, 13px);
  font-family: var(--pg-fontMono, "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace);
  line-height: 16px;
  white-space: nowrap;
}

._pc_FeedbackComposer_span_06a9fc08_0 {
  align-items: center;
  background: var(--pg-markSolid, #b5452e);
  color: var(--pg-inkOnDark, #ffffff);
  display: flex;
  font-family: var(--pg-fontMono, "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace);
  font-size: var(--pg-textMicro, 13px);
  font-weight: 600;
  height: 20px;
  justify-content: center;
  left: var(--pg-s2, 6px);
  line-height: 1;
  position: absolute;
  border-radius: var(--pg-radiusPill, 999px);
  top: var(--pg-s2, 6px);
  width: 20px;
}

._pc_FeedbackComposer_p_12d3fdc3_0 {
  background: var(--pg-markSoft, rgba(228, 132, 110, 0.12));
  border: 1px solid var(--pg-markBorder, rgba(228, 132, 110, 0.4));
  color: var(--pg-inkPrimary, #eceff4);
  display: none;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textCaption, 14px);
  font-weight: 500;
  line-height: 1.4;
  margin: 0;
  padding: var(--pg-s3, 8px) var(--pg-s4, 12px);
  border-radius: var(--pg-radiusSm, 8px);
}

._pc_FeedbackComposer_div_ab1fdb75_0.v-hasError ._pc_FeedbackComposer_p_12d3fdc3_0 {
  display: block;
}

._pc_FeedbackComposer_div_be870d19_0 {
  align-items: center;
  display: flex;
  gap: var(--pg-s3, 8px);
  justify-content: flex-end;
}

._pc_FeedbackComposer_label_2ef25c67_0 {
  align-items: center;
  background: transparent;
  border: 1px solid transparent;
  box-sizing: border-box;
  color: var(--pg-inkSecondary, #d9dfe7);
  cursor: pointer;
  display: inline-flex;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textBody, 15px);
  font-weight: 500;
  gap: var(--pg-s1, 4px);
  justify-content: center;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  padding: 0 var(--pg-s3, 8px);
  position: relative;
  border-radius: var(--pg-radiusMd, 12px);
  white-space: nowrap;
}

._pc_FeedbackComposer_div_ab1fdb75_0:hover ._pc_FeedbackComposer_label_2ef25c67_0 {
  background: var(--pg-bgWellHover, rgba(255, 255, 255, 0.075));
  color: var(--pg-inkPrimary, #eceff4);
}

._pc_FeedbackComposer_div_ab1fdb75_0:focus-visible ._pc_FeedbackComposer_label_2ef25c67_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: -2px;
}

._pc_FeedbackComposer_div_ab1fdb75_0.v-cancelFocused ._pc_FeedbackComposer_label_2ef25c67_0, ._pc_FeedbackComposer_div_ab1fdb75_0:has(input[name=cancel-feedback]:focus-visible) ._pc_FeedbackComposer_label_2ef25c67_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: -2px;
}

._pc_FeedbackComposer_input_93fe86d3_0 {
  cursor: pointer;
  height: 100%;
  inset: 0;
  margin: 0;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  opacity: 0;
  position: absolute;
  width: 100%;
}

._pc_FeedbackComposer_label_ee7d7c6b_0 {
  align-items: center;
  background: var(--pg-inkPrimary, #eceff4);
  border: 1px solid transparent;
  box-sizing: border-box;
  color: var(--pg-inkOnSolid, #08090a);
  cursor: pointer;
  display: inline-flex;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textBody, 15px);
  font-weight: 500;
  justify-content: center;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  padding: 0 var(--pg-s6, 20px);
  position: relative;
  border-radius: var(--pg-radiusMd, 12px);
  white-space: nowrap;
}

._pc_FeedbackComposer_div_ab1fdb75_0:hover ._pc_FeedbackComposer_label_ee7d7c6b_0 {
  background: var(--pg-solidHover, #ffffff);
}

._pc_FeedbackComposer_div_ab1fdb75_0:focus-visible ._pc_FeedbackComposer_label_ee7d7c6b_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: 2px;
}

._pc_FeedbackComposer_div_ab1fdb75_0.v-sendFocused ._pc_FeedbackComposer_label_ee7d7c6b_0, ._pc_FeedbackComposer_div_ab1fdb75_0:has(input[name=send-feedback]:focus-visible) ._pc_FeedbackComposer_label_ee7d7c6b_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: 2px;
}

._pc_FeedbackComposer_div_ab1fdb75_0.v-requireComment.v-blank ._pc_FeedbackComposer_label_ee7d7c6b_0, ._pc_FeedbackComposer_div_ab1fdb75_0.v-requireComment:has(textarea:placeholder-shown) ._pc_FeedbackComposer_label_ee7d7c6b_0 {
  background: var(--pg-bgWell, rgba(255, 255, 255, 0.04));
  color: var(--pg-inkMuted, #c6cfdc);
  pointer-events: none;
}

._pc_FeedbackComposer_input_bc021404_0 {
  cursor: pointer;
  height: 100%;
  inset: 0;
  margin: 0;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  opacity: 0;
  position: absolute;
  width: 100%;
}

._pc_FeedbackComposer_div_ab1fdb75_0.v-requireComment.v-blank ._pc_FeedbackComposer_input_bc021404_0, ._pc_FeedbackComposer_div_ab1fdb75_0.v-requireComment:has(textarea:placeholder-shown) ._pc_FeedbackComposer_input_bc021404_0 {
  display: none;
}

.pc-s-60c6240b.pc-s-60c6240b {
  background: var(--pg-bgFrost, rgba(24, 27, 34, 0.94));
}

.pc-s-ca31cf6e.pc-s-ca31cf6e {
  border: 1px solid var(--pg-hairline, rgba(255, 255, 255, 0.09));
}

.pc-s-461d4d80.pc-s-461d4d80 {
  box-sizing: border-box;
}

.pc-s-23c277b1.pc-s-23c277b1 {
  color: var(--pg-inkPrimary, #eceff4);
}

.pc-s-6f43bf06.pc-s-6f43bf06 {
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
}

.pc-s-839a13e2.pc-s-839a13e2 {
  font-size: var(--pg-textBody, 15px);
}

.pc-s-94fb1238.pc-s-94fb1238 {
  box-shadow: 0 8px 28px var(--pg-shadowSoft, rgba(0, 0, 0, 0.34));
}

.pc-s-bb3fe8c9.pc-s-bb3fe8c9 {
  background: var(--pg-bgSurface, #181b22);
}

.pc-s-686bfc4d.pc-s-686bfc4d {
  display: flex;
}

.pc-s-2bc76413.pc-s-2bc76413 {
  flex-direction: column;
}

.pc-s-981e1945.pc-s-981e1945 {
  overflow-x: hidden;
}

.pc-s-211329dc.pc-s-211329dc {
  overflow-y: hidden;
}

.pc-s-4e6f52b7.pc-s-4e6f52b7 {
  border-top-left-radius: var(--pg-radiusLg, 16px);
}

.pc-s-ac0186d2.pc-s-ac0186d2 {
  border-top-right-radius: var(--pg-radiusLg, 16px);
}

.pc-s-8c7af4cc.pc-s-8c7af4cc {
  border-bottom-right-radius: var(--pg-radiusLg, 16px);
}

.pc-s-45124809.pc-s-45124809 {
  border-bottom-left-radius: var(--pg-radiusLg, 16px);
}

.pc-s-eb2ab70e.pc-s-eb2ab70e {
  width: 100%;
}

.pc-s-e33962fd.pc-s-e33962fd {
  align-items: center;
}

.pc-s-a68da53a.pc-s-a68da53a {
  background: var(--pg-inkPrimary, #eceff4);
}

.pc-s-f91831cc.pc-s-f91831cc {
  border: 1px solid transparent;
}

.pc-s-c9e01dd8.pc-s-c9e01dd8 {
  color: var(--pg-inkOnSolid, #08090a);
}

.pc-s-7d440dff.pc-s-7d440dff {
  cursor: pointer;
}

.pc-s-a3d6e339.pc-s-a3d6e339 {
  display: inline-flex;
}

.pc-s-3db5db27.pc-s-3db5db27 {
  font-size: var(--pg-textCaption, 14px);
}

.pc-s-a8cc7417.pc-s-a8cc7417 {
  font-weight: 500;
}

.pc-s-fb9a1ec9.pc-s-fb9a1ec9 {
  justify-content: center;
}

.pc-s-3e08fa10.pc-s-3e08fa10 {
  min-height: var(--pg-hitTarget, 44px);
}

.pc-s-554d94b9.pc-s-554d94b9 {
  min-width: var(--pg-hitTarget, 44px);
}

.pc-s-d409317b.pc-s-d409317b {
  padding-top: 0;
}

.pc-s-0bd313dc.pc-s-0bd313dc {
  padding-right: var(--pg-s4, 12px);
}

.pc-s-c069aaa3.pc-s-c069aaa3 {
  padding-bottom: 0;
}

.pc-s-307d3589.pc-s-307d3589 {
  padding-left: var(--pg-s4, 12px);
}

.pc-s-2f33d597.pc-s-2f33d597 {
  border-top-left-radius: var(--pg-radiusMd, 12px);
}

.pc-s-a9096b2e.pc-s-a9096b2e {
  border-top-right-radius: var(--pg-radiusMd, 12px);
}

.pc-s-542e9394.pc-s-542e9394 {
  border-bottom-right-radius: var(--pg-radiusMd, 12px);
}

.pc-s-8a37a4f5.pc-s-8a37a4f5 {
  border-bottom-left-radius: var(--pg-radiusMd, 12px);
}

.pc-s-12393ae1.pc-s-12393ae1 {
  white-space: nowrap;
}

.pc-s-537b7fe7.pc-s-537b7fe7:hover {
  background: var(--pg-solidHover, #ffffff);
}

.pc-s-8803affa.pc-s-8803affa:focus-visible {
  outline: 2px solid var(--pg-accent, #b2d4fa);
}

.pc-s-f1918bed.pc-s-f1918bed:focus-visible {
  outline-offset: 2px;
}

.pc-s-16cccb1e.pc-s-16cccb1e {
  background: transparent;
}

.pc-s-3e2392f5.pc-s-3e2392f5 {
  color: var(--pg-inkSecondary, #d9dfe7);
}

.pc-s-da511551.pc-s-da511551 {
  row-gap: var(--pg-s1, 4px);
}

.pc-s-34d5c8d3.pc-s-34d5c8d3 {
  column-gap: var(--pg-s1, 4px);
}

.pc-s-0cea71ac.pc-s-0cea71ac {
  padding-right: var(--pg-s3, 8px);
}

.pc-s-d730ac8b.pc-s-d730ac8b {
  padding-left: var(--pg-s3, 8px);
}

.pc-s-30ad15c3.pc-s-30ad15c3:hover {
  background: var(--pg-bgWellHover, rgba(255, 255, 255, 0.075));
}

.pc-s-d73bb30c.pc-s-d73bb30c:hover {
  color: var(--pg-inkPrimary, #eceff4);
}

.pc-s-5e3c477e.pc-s-5e3c477e:focus-visible {
  outline-offset: -2px;
}

.pc-s-a7281c17.pc-s-a7281c17 {
  height: 100%;
}

.pc-s-8193127b.pc-s-8193127b {
  top: 0;
}

.pc-s-bcbbd74a.pc-s-bcbbd74a {
  right: 0;
}

.pc-s-262195a3.pc-s-262195a3 {
  bottom: 0;
}

.pc-s-4a72b9d9.pc-s-4a72b9d9 {
  left: 0;
}

.pc-s-4c2e8848.pc-s-4c2e8848 {
  margin-top: 0;
}

.pc-s-dd57f5b9.pc-s-dd57f5b9 {
  margin-right: 0;
}

.pc-s-c85968fe.pc-s-c85968fe {
  margin-bottom: 0;
}

.pc-s-822504c4.pc-s-822504c4 {
  margin-left: 0;
}

.pc-s-793d399d.pc-s-793d399d {
  opacity: 0;
}

.pc-s-af58a838.pc-s-af58a838 {
  position: absolute;
}

.pc-s-74fc6de0.pc-s-74fc6de0 {
  border: none;
}

.pc-s-c555130f.pc-s-c555130f {
  display: block;
}

.pc-s-450fd6ec.pc-s-450fd6ec {
  line-height: 1.5;
}

.pc-s-9623c618.pc-s-9623c618 {
  outline: none;
}

.pc-s-48035d0a.pc-s-48035d0a {
  resize: none;
}

.pc-s-94466b81.pc-s-94466b81 {
  background: var(--pg-bgCanvas, #12151a);
}

.pc-s-43ad5da0.pc-s-43ad5da0 {
  border: 1px solid var(--pg-border, rgba(255, 255, 255, 0.14));
}

.pc-s-968d01f4.pc-s-968d01f4 {
  flex: 1;
}

.pc-s-58f234f9.pc-s-58f234f9 {
  height: 80px;
}

.pc-s-fcfca9fd.pc-s-fcfca9fd {
  min-width: 0;
}

.pc-s-572b9229.pc-s-572b9229 {
  position: relative;
}

.pc-s-173e9e7d.pc-s-173e9e7d {
  border-top-left-radius: var(--pg-radiusSm, 8px);
}

.pc-s-2752bc96.pc-s-2752bc96 {
  border-top-right-radius: var(--pg-radiusSm, 8px);
}

.pc-s-8bf84688.pc-s-8bf84688 {
  border-bottom-right-radius: var(--pg-radiusSm, 8px);
}

.pc-s-95c24097.pc-s-95c24097 {
  border-bottom-left-radius: var(--pg-radiusSm, 8px);
}

.pc-s-cba871d4.pc-s-cba871d4 {
  background: var(--pg-markSolid, #b5452e);
}

.pc-s-cf9a86d9.pc-s-cf9a86d9 {
  color: var(--pg-inkOnDark, #ffffff);
}

.pc-s-12a0ff15.pc-s-12a0ff15 {
  font-family: var(--pg-fontMono, "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace);
}

.pc-s-8fcedd96.pc-s-8fcedd96 {
  font-size: var(--pg-textMicro, 13px);
}

.pc-s-8851f402.pc-s-8851f402 {
  font-weight: 600;
}

.pc-s-9a0d7a43.pc-s-9a0d7a43 {
  height: 20px;
}

.pc-s-d8b25daa.pc-s-d8b25daa {
  left: var(--pg-s2, 6px);
}

.pc-s-9f00f2a5.pc-s-9f00f2a5 {
  line-height: 1;
}

.pc-s-382f29e9.pc-s-382f29e9 {
  border-top-left-radius: var(--pg-radiusPill, 999px);
}

.pc-s-c6a24eb2.pc-s-c6a24eb2 {
  border-top-right-radius: var(--pg-radiusPill, 999px);
}

.pc-s-4aac54e0.pc-s-4aac54e0 {
  border-bottom-right-radius: var(--pg-radiusPill, 999px);
}

.pc-s-ed6c3f6f.pc-s-ed6c3f6f {
  border-bottom-left-radius: var(--pg-radiusPill, 999px);
}

.pc-s-db588a8c.pc-s-db588a8c {
  top: var(--pg-s2, 6px);
}

.pc-s-ac1ed6b6.pc-s-ac1ed6b6 {
  width: 20px;
}

.pc-s-d4d3ae89.pc-s-d4d3ae89 {
  bottom: var(--pg-s3, 8px);
}

.pc-s-4765561c.pc-s-4765561c {
  row-gap: var(--pg-s0, 2px);
}

.pc-s-5d3e2cba.pc-s-5d3e2cba {
  column-gap: var(--pg-s0, 2px);
}

.pc-s-df709f8b.pc-s-df709f8b {
  left: var(--pg-s3, 8px);
}

.pc-s-f5c1dfdc.pc-s-f5c1dfdc {
  color: var(--pg-inkMuted, #c6cfdc);
}

.pc-s-b02f4119.pc-s-b02f4119 {
  line-height: 16px;
}
`;

// raw-css:/Users/craig/Developer/fourthplaces/paraglide/packages/overlay/src/pc/paraglide.pc.css
var paraglide_pc_default = `:root {
  --pg-bgApp: #0e1014;
  --pg-bgCanvas: #12151a;
  --pg-bgSurface: #181b22;
  --pg-bgSubtle: #14171d;
  --pg-bgWell: rgba(255, 255, 255, 0.04);
  --pg-bgWellHover: rgba(255, 255, 255, 0.075);
  --pg-bgWellActive: rgba(255, 255, 255, 0.11);
  --pg-bgScrim: rgba(10, 12, 16, 0.42);
  --pg-bgFrost: rgba(24, 27, 34, 0.94);
  --pg-cueSurface: #354f6c;
  --pg-hairline: rgba(255, 255, 255, 0.09);
  --pg-border: rgba(255, 255, 255, 0.14);
  --pg-borderStrong: rgba(255, 255, 255, 0.22);
  --pg-shadowSoft: rgba(0, 0, 0, 0.34);
  --pg-shadowFloat: rgba(0, 0, 0, 0.46);
  --pg-inkPrimary: #eceff4;
  --pg-inkSecondary: #d9dfe7;
  --pg-inkMuted: #c6cfdc;
  --pg-inkOnDark: #ffffff;
  --pg-inkOnSolid: #08090a;
  --pg-accent: #b2d4fa;
  --pg-accentSoft: rgba(130, 174, 224, 0.12);
  --pg-accentBorder: rgba(130, 174, 224, 0.36);
  --pg-markSolid: #b5452e;
  --pg-markInk: #e4846e;
  --pg-markSoft: rgba(228, 132, 110, 0.12);
  --pg-markBorder: rgba(228, 132, 110, 0.4);
  --pg-redactFill: #000000;
  --pg-redactBorder: rgba(236, 239, 244, 0.24);
  --pg-dotReady: #6ec498;
  --pg-dotAsk: #e2b870;
  --pg-dotStrict: #bda3e6;
  --pg-solidHover: #ffffff;
  --pg-fontSans: "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
  --pg-fontMono: "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace;
  --pg-fontEditorial: Georgia, "Times New Roman", serif;
  --pg-textMicro: 13px;
  --pg-textCaption: 14px;
  --pg-textBody: 15px;
  --pg-textTitle: 16px;
  --pg-textHeading: 19px;
  --pg-s0: 2px;
  --pg-s1: 4px;
  --pg-s2: 6px;
  --pg-s3: 8px;
  --pg-s4: 12px;
  --pg-s5: 16px;
  --pg-s6: 20px;
  --pg-s7: 24px;
  --pg-s8: 32px;
  --pg-radiusXs: 4px;
  --pg-radiusSm: 8px;
  --pg-radiusMd: 12px;
  --pg-radiusLg: 16px;
  --pg-radiusPill: 999px;
  --pg-hitTarget: 44px;
  --pg-zPin: 2;
  --pg-zDock: 3;
  --pg-zNote: 4;
  --pg-zScrim: 5;
  --pg-zOverlay: 2147483640;
}

:root[data-pc-variant~="light"], :host([data-pc-variant~="light"]), [data-pc-variant~="light"] {
  --pg-bgApp: #f3f1ec;
  --pg-bgCanvas: #f7f6f2;
  --pg-bgSurface: #ffffff;
  --pg-bgSubtle: #f5f3ee;
  --pg-bgWell: rgba(22, 25, 32, 0.04);
  --pg-bgWellHover: rgba(22, 25, 32, 0.075);
  --pg-bgWellActive: rgba(22, 25, 32, 0.11);
  --pg-bgScrim: rgba(22, 25, 32, 0.22);
  --pg-bgFrost: rgba(255, 255, 255, 0.94);
  --pg-cueSurface: #deecfb;
  --pg-hairline: rgba(22, 25, 32, 0.08);
  --pg-border: rgba(22, 25, 32, 0.13);
  --pg-borderStrong: rgba(22, 25, 32, 0.22);
  --pg-shadowSoft: rgba(22, 25, 32, 0.08);
  --pg-shadowFloat: rgba(22, 25, 32, 0.14);
  --pg-inkPrimary: #191c23;
  --pg-inkSecondary: #393d44;
  --pg-inkMuted: #44474f;
  --pg-inkOnDark: #ffffff;
  --pg-inkOnSolid: #ffffff;
  --pg-accent: #24558f;
  --pg-accentSoft: rgba(36, 85, 143, 0.09);
  --pg-accentBorder: rgba(36, 85, 143, 0.3);
  --pg-markSolid: #a83c26;
  --pg-markInk: #a83c26;
  --pg-markSoft: rgba(168, 60, 38, 0.09);
  --pg-markBorder: rgba(168, 60, 38, 0.32);
  --pg-redactFill: #000000;
  --pg-redactBorder: rgba(25, 28, 35, 0.35);
  --pg-dotReady: #1e6e45;
  --pg-dotAsk: #8f5b12;
  --pg-dotStrict: #5e3b94;
  --pg-solidHover: #2a2f3b;
}

._pc_Step1_AmbientCorner_div_8ec500b1_0 {
  overflow: hidden;
  position: relative;
  border-radius: var(--pg-radiusLg, 16px);
}

._pc_ResearchPage_div_fe4ec08c_0 {
  background: var(--pg-bgCanvas, #12151a);
  box-sizing: border-box;
  color: var(--pg-inkPrimary, #eceff4);
  container-type: inline-size;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textBody, 15px);
  height: 720px;
  position: relative;
  width: 100%;
}

._pc_ResearchPage_header_c05acfa4_0 {
  align-items: center;
  border-bottom: 1px solid var(--pg-hairline, rgba(255, 255, 255, 0.09));
  box-sizing: border-box;
  display: flex;
  gap: var(--pg-s4, 12px);
  height: 64px;
  justify-content: space-between;
  padding: 0 6%;
}

._pc_ResearchPage_div_fe4ec08c_0.v-pointing.v-narrow ._pc_ResearchPage_header_c05acfa4_0 {
  visibility: hidden;
}

@media (max-width: 630px) {
  ._pc_ResearchPage_div_fe4ec08c_0.v-pointing ._pc_ResearchPage_header_c05acfa4_0 {
    visibility: hidden;
  }
}

._pc_ResearchPage_div_12d3206b_0 {
  align-items: center;
  display: flex;
  gap: var(--pg-s4, 12px);
  justify-content: flex-start;
}

._pc_OmonoMark_svg_4d441e85_0 {
  color: inherit;
  display: block;
  flex-shrink: 0;
  height: 28px;
  width: 28px;
}

._pc_ResearchPage_span_4d6a47d4_0 {
  color: var(--pg-inkPrimary, #eceff4);
  font-family: var(--pg-fontEditorial, Georgia, "Times New Roman", serif);
  font-weight: 400;
  font-size: var(--pg-textHeading, 19px);
  letter-spacing: 0.01em;
  margin: 0;
}

._pc_ResearchPage_button_56ef2276_0 {
  align-items: center;
  background: transparent;
  border: none;
  color: var(--pg-inkMuted, #c6cfdc);
  cursor: pointer;
  display: inline-flex;
  justify-content: center;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  padding: 0;
  border-radius: var(--pg-radiusSm, 8px);
}

._pc_ResearchPage_div_fe4ec08c_0:hover ._pc_ResearchPage_button_56ef2276_0 {
  background: var(--pg-bgWellHover, rgba(255, 255, 255, 0.075));
  color: var(--pg-inkPrimary, #eceff4);
}

._pc_ResearchPage_div_fe4ec08c_0:focus-visible ._pc_ResearchPage_button_56ef2276_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
}

._pc_LibraryIcon_svg_6fcf93f0_0 {
  color: inherit;
  display: block;
  flex-shrink: 0;
  height: 20px;
  width: 20px;
}

._pc_ResearchPage_p_98fcd3b5_0 {
  color: var(--pg-inkMuted, #c6cfdc);
  font-family: var(--pg-fontMono, "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace);
  font-size: var(--pg-textMicro, 13px);
  left: 6%;
  letter-spacing: 0.06em;
  line-height: 16px;
  margin: 0;
  position: absolute;
  top: 82px;
  white-space: pre;
}

._pc_ResearchPage_h1_410b814d_0 {
  color: var(--pg-inkPrimary, #eceff4);
  font-family: var(--pg-fontEditorial, Georgia, "Times New Roman", serif);
  font-weight: 400;
  font-size: clamp(22px, 5.24cqw, 44px);
  left: 6%;
  letter-spacing: -0.02em;
  line-height: 1;
  margin: 0;
  position: absolute;
  top: 132px;
  white-space: nowrap;
}

._pc_ResearchPage_div_fe4ec08c_0.v-capture ._pc_ResearchPage_h1_410b814d_0 {
  display: none;
}

._pc_ResearchPage_div_f711cdcc_0 {
  background: var(--pg-redactFill, #000000);
  display: none;
  height: 34px;
  left: 6%;
  max-width: 300px;
  position: absolute;
  top: 132px;
  width: 49%;
}

._pc_ResearchPage_div_fe4ec08c_0.v-capture ._pc_ResearchPage_div_f711cdcc_0 {
  display: block;
}

._pc_ResearchPage_div_b573c056_0 {
  height: var(--pg-hitTarget, 44px);
  position: absolute;
  right: 6%;
  top: 130px;
  width: 110px;
}

._pc_ResearchPage_button_f413ec07_0 {
  align-items: center;
  background: transparent;
  border: 1px solid var(--pg-border, rgba(255, 255, 255, 0.14));
  box-sizing: border-box;
  color: var(--pg-inkPrimary, #eceff4);
  cursor: pointer;
  display: inline-flex;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textCaption, 14px);
  font-weight: 500;
  gap: var(--pg-s3, 8px);
  height: var(--pg-hitTarget, 44px);
  justify-content: center;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  padding: 0;
  border-radius: var(--pg-radiusSm, 8px);
  width: 110px;
}

._pc_ResearchPage_div_fe4ec08c_0:hover ._pc_ResearchPage_button_f413ec07_0 {
  background: var(--pg-bgWellHover, rgba(255, 255, 255, 0.075));
}

._pc_ResearchPage_div_fe4ec08c_0:focus-visible ._pc_ResearchPage_button_f413ec07_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: 2px;
}

._pc_ResearchPage_div_fe4ec08c_0.v-capture ._pc_ResearchPage_button_f413ec07_0 {
  background: var(--pg-accentSoft, rgba(130, 174, 224, 0.12));
  border-color: var(--pg-accent, #b2d4fa);
}

._pc_ResearchPage_div_fe4ec08c_0.v-compareOpen ._pc_ResearchPage_button_f413ec07_0 {
  background: var(--pg-accentSoft, rgba(130, 174, 224, 0.12));
  border-color: var(--pg-accent, #b2d4fa);
}

._pc_ResearchPage_div_fe4ec08c_0.v-compareDisabled ._pc_ResearchPage_button_f413ec07_0 {
  cursor: not-allowed;
  opacity: 0.45;
  pointer-events: none;
}

._pc_PanesIcon_svg_e17cb3f8_0 {
  color: inherit;
  display: block;
  flex-shrink: 0;
  height: 16px;
  width: 16px;
}

._pc_ResearchPage_div_c6cc0fc9_0 {
  box-sizing: border-box;
  display: flex;
  height: 192px;
  left: 6%;
  position: absolute;
  right: 6%;
  top: 204px;
}

._pc_ResearchPage_div_ebf47a6e_0 {
  border: 1px solid var(--pg-border, rgba(255, 255, 255, 0.14));
  box-sizing: border-box;
  height: 100%;
  width: 100%;
}

._pc_ResearchPage_div_fe4ec08c_0.v-capture ._pc_ResearchPage_div_ebf47a6e_0 {
  width: 50%;
}

._pc_ResearchPage_div_fe4ec08c_0.v-compareOpen ._pc_ResearchPage_div_ebf47a6e_0 {
  width: 50%;
}

._pc_CorridorMap_div_55082f3b_0 {
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='760' height='192' viewBox='0 0 760 192'%3E%3Cdefs%3E%3Cpattern id='a' width='30' height='18' patternUnits='userSpaceOnUse' patternTransform='rotate(-4)'%3E%3Cpath d='M1 1h27v15H1z' fill='%23dfdbd2'/%3E%3C/pattern%3E%3Cpattern id='b' width='17' height='17' patternUnits='userSpaceOnUse' patternTransform='rotate(38)'%3E%3Cpath d='M1 1h14v14H1z' fill='%23d6d2c8'/%3E%3C/pattern%3E%3Cpattern id='c' width='34' height='19' patternUnits='userSpaceOnUse' patternTransform='rotate(14)'%3E%3Cpath d='M1 1h31v16H1z' fill='%23dfdbd2'/%3E%3C/pattern%3E%3C/defs%3E%3Cpath d='M0 0h760v192H0z' fill='%23eeebe4'/%3E%3Cpath d='M0 0h760v192H0z' fill='url(%23a)'/%3E%3Cg fill='%23eeebe4'%3E%3Cpath d='M178 0H404L440 60 372 88 206 118 176 60z'/%3E%3Cpath d='M430 0H760V180L690 104 590 122 540 100 500 62z'/%3E%3C/g%3E%3Cpath d='M178 0H404L440 60 372 88 206 118 176 60z' fill='url(%23b)'/%3E%3Cpath d='M430 0H760V180L690 104 590 122 540 100 500 62z' fill='url(%23c)'/%3E%3Cpath transform='rotate(38)' d='M256-152h14v14h-14zM290-152h14v14h-14zM273-169h14v14h-14zM290-203h14v14h-14z' fill='%23bfbbb0'/%3E%3Cg fill='%23d0d2c3' stroke='%23bcbfae' stroke-width='.7'%3E%3Cpath d='M610 44l54-6 10 26-52 8zM420 150l46-5 4 26-46 5zM34 72c30-16 104-8 124 18 10 24-12 44-40 44-34 2-82-4-90-28-4-14-4-28 6-34z'/%3E%3C/g%3E%3Cg fill='%23c2c8c8' stroke='%239fa8a9' stroke-width='.8'%3E%3Cpath d='M50 84c12-10 34-6 38 8 4 16-6 30-20 28-16-2-30-24-18-36zM106 88c12-6 34 0 38 14 2 14-12 24-24 20-14-4-26-28-14-34z'/%3E%3C/g%3E%3Cg fill='none' stroke='%23a9b2b3' stroke-width='.6'%3E%3Cpath d='M55 89c8-6 24-4 27 5 3 11-4 20-13 19-11-2-21-17-14-24zM111 93c8-4 24 1 27 10 1 9-9 16-17 13-10-3-18-19-10-23z'/%3E%3C/g%3E%3Cg fill='none'%3E%3Cpath d='M392-20C410 20 470 30 500 62S540 120 590 122 650 84 690 104 730 170 780 178' stroke='%239fa8a9' stroke-width='28'/%3E%3Cpath d='M392-20C410 20 470 30 500 62S540 120 590 122 650 84 690 104 730 170 780 178' stroke='%23c2c8c8' stroke-width='26.4'/%3E%3Cpath d='M392-20C410 20 470 30 500 62S540 120 590 122 650 84 690 104 730 170 780 178' stroke='%23adb6b7' stroke-width='20'/%3E%3Cpath d='M392-20C410 20 470 30 500 62S540 120 590 122 650 84 690 104 730 170 780 178' stroke='%23c2c8c8' stroke-width='18.8'/%3E%3C/g%3E%3Cellipse cx='454' cy='31' rx='11' ry='3.6' transform='rotate(38 454 31)' fill='%23dfdbd2' stroke='%239fa8a9' stroke-width='.7'/%3E%3Cg fill='none' stroke='%23777b7a' stroke-width='6'%3E%3Cpath d='M408 22L427-4M489 72L511 51.5M590 106V138M683 118L697 90'/%3E%3C/g%3E%3Cg fill='none' stroke='%23f8f6f1' stroke-width='3.6'%3E%3Cpath d='M284 192L427-4M360 192L566 0M590 0V192M646 192L742 0M0 150L548 132M0 62L394 20M622 158L760 146M520 28L760 78'/%3E%3C/g%3E%3Cg fill='none'%3E%3Cpath d='M150-10C160 60 200 150 300 150S470 140 540 200' stroke='%23a8a59b' stroke-width='5'/%3E%3Cpath d='M150-10C160 60 200 150 300 150S470 140 540 200' stroke='%23eeebe4' stroke-width='3'/%3E%3Cpath d='M150-10C160 60 200 150 300 150S470 140 540 200' stroke='%23a8a59b' stroke-width='.7'/%3E%3Cpath d='M380 92C372 130 350 150 344 200' stroke='%23585c60' stroke-width='1.5' stroke-dasharray='5 3'/%3E%3Cpath d='M-10 178C80 174 140 152 210 122S318 104 380 92 470 88 508 56 640 22 770 14' stroke='%23f3f0ea' stroke-width='10'/%3E%3Cpath d='M-10 178C80 174 140 152 210 122S318 104 380 92 470 88 508 56 640 22 770 14' stroke='%23262a30' stroke-width='4.4'/%3E%3C/g%3E%3Cg fill='%23f8f6f1' stroke='%23262a30' stroke-width='2.2'%3E%3Ccircle cx='107.5' cy='159.8' r='4.8'/%3E%3Ccircle cx='210' cy='122' r='4.8'/%3E%3Ccircle cx='298' cy='100.2' r='4.8'/%3E%3Ccircle cx='380' cy='92' r='7.4'/%3E%3Ccircle cx='380' cy='92' r='2.6'/%3E%3Ccircle cx='453' cy='81.5' r='4.8'/%3E%3Ccircle cx='604.5' cy='26' r='4.8'/%3E%3Ccircle cx='696.5' cy='18.3' r='4.8'/%3E%3C/g%3E%3Cg font-family='Georgia,serif' text-anchor='middle' fill='%23262a30' paint-order='stroke' stroke='%23eeebe4' stroke-width='4' stroke-linejoin='round'%3E%3Ctext x='381' y='73' font-size='12' letter-spacing='2'%3ENICOLLET%3C/text%3E%3Ctext x='248' y='62' font-size='13' font-style='italic'%3EDowntown%3C/text%3E%3Ctext transform='translate(526 92) rotate(46)' y='4' font-size='12' font-style='italic' fill='%23374043' stroke='%23c2c8c8' stroke-width='3'%3EMississippi%3C/text%3E%3C/g%3E%3Cg fill='none' stroke='%23262a30' stroke-width='.9'%3E%3Cpath d='M24 40V14M19 22l5-8 5 8M40 36v4h60v-4M70 37v3'/%3E%3C/g%3E%3C/svg%3E");
  background-position: center;
  background-repeat: no-repeat;
  background-size: cover;
  filter: invert(0.98) contrast(0.9);
  height: 192px;
  max-height: 100%;
  width: 100%;
}

._pc_CorridorMap_div_55082f3b_0.v-thumbnail {
  background-position: center -32px;
  background-size: 760px 192px;
  height: 100%;
}

:host([data-pc-variant~="light"]) ._pc_CorridorMap_div_55082f3b_0, [data-pc-variant~="light"] ._pc_CorridorMap_div_55082f3b_0 {
  filter: none;
}

._pc_ResearchPage_div_7ce33345_0 {
  background: var(--pg-bgWell, rgba(255, 255, 255, 0.04));
  border: 1px solid var(--pg-border, rgba(255, 255, 255, 0.14));
  border-left: none;
  box-sizing: border-box;
  display: none;
  height: 100%;
  width: 50%;
}

._pc_ResearchPage_div_fe4ec08c_0.v-capture ._pc_ResearchPage_div_7ce33345_0 {
  display: block;
}

._pc_ResearchPage_div_fe4ec08c_0.v-compareOpen ._pc_ResearchPage_div_7ce33345_0 {
  display: block;
}

._pc_ResearchPage_div_2c99eaf7_0 {
  align-items: center;
  box-sizing: border-box;
  display: flex;
  gap: var(--pg-s4, 12px);
  justify-content: space-between;
  left: 6%;
  position: absolute;
  right: 6%;
  top: 410px;
}

._pc_ResearchPage_p_39413756_0 {
  color: var(--pg-inkMuted, #c6cfdc);
  font-family: var(--pg-fontMono, "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace);
  font-size: var(--pg-textMicro, 13px);
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  line-height: 16px;
  margin: 0;
  white-space: pre;
}

._pc_ResearchPage_span_570350fc_0 {
  color: var(--pg-inkMuted, #c6cfdc);
  font-family: var(--pg-fontMono, "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace);
  font-size: var(--pg-textMicro, 13px);
  line-height: 16px;
  margin: 0;
}

._pc_ResearchPage_article_7895ca6d_0 {
  border-top: 1px solid var(--pg-border, rgba(255, 255, 255, 0.14));
  box-sizing: border-box;
  left: 6%;
  padding-top: var(--pg-s6, 20px);
  position: absolute;
  right: 6%;
  top: 448px;
}

._pc_ResearchPage_h2_78774513_0 {
  color: var(--pg-inkPrimary, #eceff4);
  font-family: var(--pg-fontEditorial, Georgia, "Times New Roman", serif);
  font-weight: 400;
  font-size: clamp(22px, 3.4cqw, 28px);
  letter-spacing: -0.01em;
  line-height: 1.2;
  margin: 0;
}

._pc_ResearchPage_p_6b13971d_0 {
  color: var(--pg-inkSecondary, #d9dfe7);
  font-family: var(--pg-fontEditorial, Georgia, "Times New Roman", serif);
  font-weight: 400;
  font-size: var(--pg-textBody, 15px);
  line-height: 1.6;
  margin: 0;
  margin-top: var(--pg-s3, 8px);
  max-width: 560px;
}

._pc_ResearchPage_p_81678c3c_0 {
  color: var(--pg-inkMuted, #c6cfdc);
  font-family: var(--pg-fontMono, "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace);
  font-size: var(--pg-textMicro, 13px);
  line-height: 16px;
  margin: 0;
  margin-top: var(--pg-s5, 16px);
}

._pc_Step1_AmbientCorner_div_c3ce726e_0 {
  bottom: var(--pg-s6, 20px);
  position: absolute;
  right: var(--pg-s6, 20px);
}

._pc_CornerTrigger_button_0cb4f52a_0 {
  align-items: center;
  background: var(--pg-bgFrost, rgba(24, 27, 34, 0.94));
  border: 1px solid var(--pg-hairline, rgba(255, 255, 255, 0.09));
  box-sizing: border-box;
  color: var(--pg-inkSecondary, #d9dfe7);
  cursor: pointer;
  display: inline-flex;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textCaption, 14px);
  font-weight: 500;
  gap: var(--pg-s3, 8px);
  justify-content: center;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  padding: 0 var(--pg-s4, 12px);
  border-radius: var(--pg-radiusPill, 999px);
  box-shadow: 0 8px 28px var(--pg-shadowSoft, rgba(0, 0, 0, 0.34));
  white-space: nowrap;
}

._pc_CornerTrigger_button_0cb4f52a_0:hover {
  background: var(--pg-bgWellHover, rgba(255, 255, 255, 0.075));
  color: var(--pg-inkPrimary, #eceff4);
}

._pc_CornerTrigger_button_0cb4f52a_0:focus-visible {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: -2px;
}

._pc_CornerTrigger_button_0cb4f52a_0:hover {
  background: var(--pg-bgSurface, #181b22);
  color: var(--pg-inkPrimary, #eceff4);
}

._pc_CornerTrigger_button_0cb4f52a_0:focus-visible {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: 2px;
}

._pc_CornerTrigger_span_94ee553e_0 {
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%237f8794' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M2.5 10.5 21.5 3 15 20.5 10.5 13.5Z M10.5 13.5 21.5 3 M10.5 13.5 9.5 19 12.5 16.5'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-size: 100% 100%;
  display: block;
  flex-shrink: 0;
  height: 16px;
  width: 16px;
}

._pc_PointToComment_div_ab6c0fa4_0 {
  overflow: hidden;
  position: relative;
  border-radius: var(--pg-radiusLg, 16px);
}

._pc_PointToComment_label_c71408d0_0 {
  background: var(--pg-accentSoft, rgba(130, 174, 224, 0.12));
  cursor: crosshair;
  height: var(--pg-hitTarget, 44px);
  outline: 1px solid var(--pg-accent, #b2d4fa);
  position: absolute;
  border-radius: var(--pg-radiusSm, 8px);
  right: 6%;
  top: 130px;
  width: 110px;
}

._pc_PointToComment_div_ab6c0fa4_0.v-pointFocused ._pc_PointToComment_label_c71408d0_0, ._pc_PointToComment_div_ab6c0fa4_0:has(input[name=point-compare]:focus-visible) ._pc_PointToComment_label_c71408d0_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: 2px;
}

._pc_PointToComment_input_49f29348_0 {
  cursor: crosshair;
  height: 100%;
  inset: 0;
  margin: 0;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  opacity: 0;
  position: absolute;
  width: 100%;
}

._pc_PointToComment_div_b7dff508_0 {
  display: flex;
  justify-content: center;
  left: 0;
  pointer-events: none;
  position: absolute;
  right: 0;
  top: 12px;
}

._pc_PointToComment_div_ab6c0fa4_0.v-pointed ._pc_PointToComment_div_b7dff508_0, ._pc_PointToComment_div_ab6c0fa4_0:has(input[name=point-compare]:checked) ._pc_PointToComment_div_b7dff508_0 {
  display: none;
}

._pc_PointCue_div_f4a3fb0c_0 {
  align-items: center;
  background: var(--pg-cueSurface, #354f6c);
  border: 1px solid var(--pg-accentBorder, rgba(130, 174, 224, 0.36));
  box-sizing: border-box;
  color: var(--pg-inkPrimary, #eceff4);
  display: flex;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textBody, 15px);
  font-weight: 600;
  gap: var(--pg-s3, 8px);
  height: 44px;
  padding: 0 var(--pg-s5, 16px);
  border-radius: var(--pg-radiusPill, 999px);
  box-shadow: 0 8px 28px var(--pg-shadowSoft, rgba(0, 0, 0, 0.34));
  transform: translateY(0px);
  white-space: nowrap;
}

._pc_PointCue_div_f4a3fb0c_0.v-confirmation {
  height: auto;
  line-height: 1.4;
  min-height: var(--pg-hitTarget, 44px);
  padding: var(--pg-s3, 8px) var(--pg-s5, 16px);
  text-align: center;
  white-space: normal;
}

._pc_PointCue_div_f4a3fb0c_0.v-closable {
  height: auto;
  line-height: 1.4;
  min-height: var(--pg-hitTarget, 44px);
  padding: 0 var(--pg-s1, 4px) 0 var(--pg-s5, 16px);
  white-space: normal;
}

._pc_PointCue_div_f4a3fb0c_0.v-entering {
  transform: translateY(-10px);
}

._pc_PointCue_svg_7dde3a9e_0 {
  display: block;
  flex-shrink: 0;
  height: 16px;
  width: 16px;
}

._pc_PointCue_div_f4a3fb0c_0.v-confirmation ._pc_PointCue_svg_7dde3a9e_0 {
  display: none;
}

._pc_PointCue_div_f4a3fb0c_0.v-confirmation ._pc_PointCue_span_3e4eefc1_0 {
  text-wrap: balance;
}

._pc_PointCue_div_f4a3fb0c_0.v-closable ._pc_PointCue_span_3e4eefc1_0 {
  padding: var(--pg-s3, 8px) 0;
  text-wrap: balance;
}

._pc_PointCue_label_11d2f1ad_0 {
  align-items: center;
  background: transparent;
  border: 1px solid transparent;
  box-sizing: border-box;
  color: var(--pg-inkPrimary, #eceff4);
  cursor: pointer;
  display: none;
  flex-shrink: 0;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textCaption, 14px);
  font-weight: 500;
  font-size: var(--pg-textHeading, 19px);
  gap: var(--pg-s1, 4px);
  height: var(--pg-hitTarget, 44px);
  justify-content: center;
  line-height: 1;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  padding: 0;
  pointer-events: auto;
  position: relative;
  border-radius: var(--pg-radiusPill, 999px);
  white-space: nowrap;
  width: var(--pg-hitTarget, 44px);
}

._pc_PointCue_div_f4a3fb0c_0:hover ._pc_PointCue_label_11d2f1ad_0 {
  background: var(--pg-bgWellHover, rgba(255, 255, 255, 0.075));
  color: var(--pg-inkPrimary, #eceff4);
}

._pc_PointCue_div_f4a3fb0c_0:focus-visible ._pc_PointCue_label_11d2f1ad_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: -2px;
}

._pc_PointCue_div_f4a3fb0c_0.v-closable ._pc_PointCue_label_11d2f1ad_0 {
  display: inline-flex;
}

._pc_PointCue_div_f4a3fb0c_0.v-exitFocused ._pc_PointCue_label_11d2f1ad_0, ._pc_PointCue_div_f4a3fb0c_0:has(input[name=exit-mode]:focus-visible) ._pc_PointCue_label_11d2f1ad_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: -2px;
}

._pc_PointCue_input_bc99d06f_0 {
  cursor: pointer;
  height: 100%;
  inset: 0;
  margin: 0;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  opacity: 0;
  position: absolute;
  width: 100%;
}

._pc_PointCue_div_f4a3fb0c_0 {
  animation: pc_blend_PointCue_0 0.2s ease-out 1 both;
}

@media (prefers-reduced-motion: reduce) {
  ._pc_PointCue_div_f4a3fb0c_0 {
    animation-duration: 0.01ms;
  }
}

._pc_PointToComment_div_d12efed5_0 {
  display: none;
  max-width: 344px;
  position: absolute;
  right: 6%;
  top: 224px;
  width: 88%;
}

._pc_PointToComment_div_ab6c0fa4_0.v-pointed ._pc_PointToComment_div_d12efed5_0, ._pc_PointToComment_div_ab6c0fa4_0:has(input[name=point-compare]:checked) ._pc_PointToComment_div_d12efed5_0 {
  display: block;
}

._pc_InlineNote_div_de01b651_0 {
  background: var(--pg-bgSurface, #181b22);
  border: 1px solid var(--pg-hairline, rgba(255, 255, 255, 0.09));
  box-sizing: border-box;
  color: var(--pg-inkPrimary, #eceff4);
  display: flex;
  flex-direction: column;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textBody, 15px);
  overflow: hidden;
  border-radius: var(--pg-radiusLg, 16px);
  box-shadow: 0 8px 28px var(--pg-shadowSoft, rgba(0, 0, 0, 0.34));
  width: 100%;
}

._pc_InlineNote_textarea_bc6ea59a_0 {
  background: transparent;
  border: none;
  box-sizing: border-box;
  color: var(--pg-inkPrimary, #eceff4);
  display: block;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textBody, 15px);
  line-height: 1.5;
  margin: 0;
  min-height: 92px;
  outline: none;
  padding: var(--pg-s4, 12px);
  border-radius: var(--pg-radiusLg, 16px);
  resize: none;
  width: 100%;
}

._pc_InlineNote_div_de01b651_0:focus-visible ._pc_InlineNote_textarea_bc6ea59a_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: -2px;
}

._pc_PointToComment_div_2b9addac_0 {
  display: none;
  left: 88%;
  position: absolute;
  top: 198px;
  transform: translate(-50%, -50%);
}

._pc_PointToComment_div_ab6c0fa4_0.v-pointed ._pc_PointToComment_div_2b9addac_0, ._pc_PointToComment_div_ab6c0fa4_0:has(input[name=point-compare]:checked) ._pc_PointToComment_div_2b9addac_0 {
  display: block;
}

._pc_Pin_button_e73d2819_0 {
  align-items: center;
  background: transparent;
  border: 1px solid transparent;
  box-sizing: border-box;
  color: var(--pg-inkSecondary, #d9dfe7);
  cursor: pointer;
  display: inline-flex;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textCaption, 14px);
  font-weight: 500;
  gap: var(--pg-s1, 4px);
  height: var(--pg-hitTarget, 44px);
  justify-content: center;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  padding: 0;
  border-radius: var(--pg-radiusPill, 999px);
  white-space: nowrap;
  width: var(--pg-hitTarget, 44px);
}

._pc_Pin_button_e73d2819_0:hover {
  background: var(--pg-bgWellHover, rgba(255, 255, 255, 0.075));
  color: var(--pg-inkPrimary, #eceff4);
}

._pc_Pin_button_e73d2819_0:focus-visible {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: -2px;
}

._pc_Pin_span_d90adc3a_0 {
  align-items: center;
  background: var(--pg-markSolid, #b5452e);
  color: var(--pg-inkOnDark, #ffffff);
  display: flex;
  font-family: var(--pg-fontMono, "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace);
  font-size: var(--pg-textMicro, 13px);
  font-weight: 600;
  height: 24px;
  justify-content: center;
  border-radius: var(--pg-radiusPill, 999px);
  width: 24px;
}

._pc_PointToComment_div_aaf830f2_0 {
  bottom: var(--pg-s6, 20px);
  position: absolute;
  right: var(--pg-s6, 20px);
}

._pc_FinishButton_button_f5b35cdb_0 {
  align-items: center;
  background: var(--pg-inkPrimary, #eceff4);
  border: 1px solid transparent;
  box-sizing: border-box;
  color: var(--pg-inkOnSolid, #08090a);
  cursor: pointer;
  display: inline-flex;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textCaption, 14px);
  font-weight: 500;
  justify-content: center;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  padding: 0 var(--pg-s6, 20px);
  border-radius: var(--pg-radiusPill, 999px);
  white-space: nowrap;
}

._pc_FinishButton_button_f5b35cdb_0:hover {
  background: var(--pg-solidHover, #ffffff);
}

._pc_FinishButton_button_f5b35cdb_0:focus-visible {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: 2px;
}

._pc_Step2_PointAndDoodle_div_a1997833_0 {
  overflow: hidden;
  position: relative;
  border-radius: var(--pg-radiusLg, 16px);
}

._pc_Step2_PointAndDoodle_div_7420dd47_0 {
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 400 216' preserveAspectRatio='none' fill='none' stroke='%23e4846e' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath vector-effect='non-scaling-stroke' d='M128 27 C82 24 39 48 25 91 C11 137 38 177 91 190 C151 205 253 201 314 187 C366 175 389 139 381 96 C373 49 326 21 257 15 C188 9 113 14 67 36 C48 45 34 58 27 74'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-size: 100% 100%;
  height: 216px;
  left: 47%;
  pointer-events: none;
  position: absolute;
  top: 192px;
  width: 50%;
}

:host([data-pc-variant~="light"]) ._pc_Step2_PointAndDoodle_div_a1997833_0 ._pc_Step2_PointAndDoodle_div_7420dd47_0, [data-pc-variant~="light"] ._pc_Step2_PointAndDoodle_div_a1997833_0 ._pc_Step2_PointAndDoodle_div_7420dd47_0 {
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 400 216' preserveAspectRatio='none' fill='none' stroke='%23b5452e' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath vector-effect='non-scaling-stroke' d='M128 27 C82 24 39 48 25 91 C11 137 38 177 91 190 C151 205 253 201 314 187 C366 175 389 139 381 96 C373 49 326 21 257 15 C188 9 113 14 67 36 C48 45 34 58 27 74'/%3E%3C/svg%3E");
}

._pc_Step2_PointAndDoodle_div_9f4c507e_0 {
  max-width: 344px;
  position: absolute;
  right: 6%;
  top: 399px;
  width: 88%;
}

._pc_Step2_PointAndDoodle_div_d0ca1a81_0 {
  left: 70%;
  position: absolute;
  top: 378px;
  transform: translate(-50%, -50%);
}

._pc_Step2_PointAndDoodle_div_0b440aa5_0 {
  bottom: var(--pg-s6, 20px);
  position: absolute;
  right: var(--pg-s6, 20px);
}

._pc_Walkthrough_div_eb33bd70_0 {
  overflow: hidden;
  position: relative;
  border-radius: var(--pg-radiusLg, 16px);
}

._pc_Walkthrough_div_04800dc4_0 {
  left: 86%;
  position: absolute;
  top: 188px;
  transform: translate(-50%, -50%);
  z-index: 1;
}

._pc_EditablePin_div_78fe6285_0 {
  align-items: center;
  display: flex;
  height: var(--pg-hitTarget, 44px);
  justify-content: center;
  position: relative;
  width: var(--pg-hitTarget, 44px);
}

._pc_EditablePin_div_78fe6285_0.v-removed, ._pc_EditablePin_div_78fe6285_0:has(input[type=checkbox]:checked) {
  display: none;
}

._pc_EditablePin_span_52be1128_0 {
  align-items: center;
  background: var(--pg-markSolid, #b5452e);
  color: var(--pg-inkOnDark, #ffffff);
  display: flex;
  font-family: var(--pg-fontMono, "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace);
  font-size: var(--pg-textMicro, 13px);
  font-weight: 600;
  height: 24px;
  justify-content: center;
  border-radius: var(--pg-radiusPill, 999px);
  width: 24px;
}

._pc_EditablePin_div_78fe6285_0.v-selected ._pc_EditablePin_span_52be1128_0, ._pc_EditablePin_div_78fe6285_0:has(input[type=radio]:checked) ._pc_EditablePin_span_52be1128_0 {
  outline: 1px solid var(--pg-inkPrimary, #eceff4);
  outline-offset: 2px;
}

._pc_EditablePin_div_78fe6285_0.v-selectFocused ._pc_EditablePin_span_52be1128_0, ._pc_EditablePin_div_78fe6285_0:has(input[type=radio]:focus-visible) ._pc_EditablePin_span_52be1128_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: 3px;
}

._pc_EditablePin_input_2b7c5d29_0 {
  cursor: pointer;
  height: 100%;
  inset: 0;
  margin: 0;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  opacity: 0;
  position: absolute;
  width: 100%;
}

._pc_EditablePin_div_5b77af6a_0 {
  background: var(--pg-bgSurface, #181b22);
  border: 1px solid var(--pg-hairline, rgba(255, 255, 255, 0.09));
  box-sizing: border-box;
  color: var(--pg-inkPrimary, #eceff4);
  display: none;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textBody, 15px);
  position: absolute;
  border-radius: var(--pg-radiusMd, 12px);
  box-shadow: 0 8px 28px var(--pg-shadowSoft, rgba(0, 0, 0, 0.34));
  top: 40px;
  width: 210px;
}

._pc_EditablePin_div_78fe6285_0.v-selected ._pc_EditablePin_div_5b77af6a_0, ._pc_EditablePin_div_78fe6285_0:has(input[type=radio]:checked) ._pc_EditablePin_div_5b77af6a_0 {
  display: block;
}

._pc_EditablePin_div_78fe6285_0.v-center ._pc_EditablePin_div_5b77af6a_0 {
  left: 50%;
  transform: translate(-50%, 0);
}

._pc_EditablePin_div_78fe6285_0.v-start ._pc_EditablePin_div_5b77af6a_0 {
  left: 0;
}

._pc_EditablePin_div_78fe6285_0.v-end ._pc_EditablePin_div_5b77af6a_0 {
  right: 0;
}

._pc_EditablePin_input_cd2684bd_0 {
  background: transparent;
  border: none;
  box-sizing: border-box;
  color: var(--pg-inkPrimary, #eceff4);
  display: block;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textCaption, 14px);
  margin: 0;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  padding: 0 var(--pg-s4, 12px);
  border-radius: var(--pg-radiusMd, 12px);
  width: 100%;
}

._pc_EditablePin_div_78fe6285_0:focus-visible ._pc_EditablePin_input_cd2684bd_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: -2px;
}

._pc_EditablePin_label_c5b0e3be_0 {
  align-items: center;
  background: transparent;
  border: 1px solid transparent;
  box-sizing: border-box;
  color: var(--pg-inkSecondary, #d9dfe7);
  cursor: pointer;
  display: flex;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textCaption, 14px);
  font-weight: 500;
  gap: var(--pg-s1, 4px);
  justify-content: center;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  padding: 0 var(--pg-s3, 8px);
  position: relative;
  border-radius: var(--pg-radiusMd, 12px);
  white-space: nowrap;
}

._pc_EditablePin_div_78fe6285_0:hover ._pc_EditablePin_label_c5b0e3be_0 {
  background: var(--pg-bgWellHover, rgba(255, 255, 255, 0.075));
  color: var(--pg-inkPrimary, #eceff4);
}

._pc_EditablePin_div_78fe6285_0:focus-visible ._pc_EditablePin_label_c5b0e3be_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: -2px;
}

._pc_EditablePin_div_78fe6285_0.v-removeFocused ._pc_EditablePin_label_c5b0e3be_0, ._pc_EditablePin_div_78fe6285_0:has(input[type=checkbox]:focus-visible) ._pc_EditablePin_label_c5b0e3be_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: -2px;
}

._pc_EditablePin_input_d71d54dd_0 {
  cursor: pointer;
  height: 100%;
  inset: 0;
  margin: 0;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  opacity: 0;
  position: absolute;
  width: 100%;
}

._pc_Walkthrough_div_0780127d_0 {
  left: 48%;
  position: absolute;
  top: 320px;
  transform: translate(-50%, -50%);
}

._pc_Walkthrough_div_068010ea_0 {
  left: 24%;
  position: absolute;
  top: 451px;
  transform: translate(-50%, -50%);
}

._pc_Walkthrough_div_d2a9a031_0 {
  bottom: var(--pg-s6, 20px);
  position: absolute;
  right: var(--pg-s6, 20px);
}

._pc_LocalEditSent_div_bc689a93_0 {
  overflow: hidden;
  position: relative;
  border-radius: var(--pg-radiusLg, 16px);
}

._pc_LocalEditSent_div_63fa8dd9_0 {
  display: flex;
  justify-content: center;
  left: var(--pg-s5, 16px);
  pointer-events: none;
  position: absolute;
  right: var(--pg-s5, 16px);
  top: var(--pg-s4, 12px);
}

._pc_ThankYou_div_018ca663_0 {
  overflow: hidden;
  position: relative;
  border-radius: var(--pg-radiusLg, 16px);
}

._pc_Workspace_div_8b3c8021_0 {
  background: var(--pg-bgCanvas, #12151a);
  box-sizing: border-box;
  color: var(--pg-inkPrimary, #eceff4);
  display: flex;
  flex-direction: column;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textBody, 15px);
  height: 720px;
  justify-content: space-between;
  overflow: hidden;
  position: relative;
  width: 100%;
}

._pc_Workspace_div_3ac3f188_0 {
  inset: 0;
  pointer-events: none;
  position: absolute;
}

._pc_Workspace_div_7e300ba4_0 {
  background-image: radial-gradient(circle at 24% 34%, var(--pg-accentSoft, rgba(130, 174, 224, 0.12)), transparent 58%);
  inset: 0;
  pointer-events: none;
  position: absolute;
}

._pc_Workspace_div_1126ea08_0 {
  background-image: radial-gradient(circle at 84% 72%, var(--pg-bgWell, rgba(255, 255, 255, 0.04)), transparent 54%);
  inset: 0;
  opacity: 0.5;
  pointer-events: none;
  position: absolute;
}

._pc_Workspace_div_9602de6c_0 {
  background-image: radial-gradient(circle, var(--pg-hairline, rgba(255, 255, 255, 0.09)) 1px, transparent 1px);
  background-size: 24px 24px;
  inset: 0;
  pointer-events: none;
  position: absolute;
}

._pc_Workspace_div_067f9c15_0 {
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 720' preserveAspectRatio='none' fill='none' stroke-width='1.25' stroke-linecap='round'%3E%3Cpath d='M20 255C36 255 45 300 45 394L45 446' stroke='%238f9fb3' stroke-opacity='.7' vector-effect='non-scaling-stroke'/%3E%3Cpath d='M45 446C60 446 52 220 65 220L78 220' stroke='%23ab9a86' stroke-opacity='.7' vector-effect='non-scaling-stroke'/%3E%3Cpath d='M20 255C20 120 78 64 78 168L78 220' stroke='%238f98a5' stroke-opacity='.5' stroke-dasharray='2 6' vector-effect='non-scaling-stroke'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-size: 100% 100%;
  inset: 0;
  pointer-events: none;
  position: absolute;
}

._pc_AgentNode_div_69ea7fe5_0 {
  align-items: center;
  display: flex;
  flex-direction: column;
  gap: var(--pg-s3, 8px);
  left: calc(var(--pc-xPct, 50) * 1%);
  position: absolute;
  top: calc(var(--pc-yPx, 40) * 1px);
  transform: translate(-50%, -40px);
  white-space: nowrap;
}

._pc_AgentNode_div_8f50b86b_0 {
  align-items: center;
  background: var(--pg-bgCanvas, #12151a);
  border: 1px solid var(--pg-hairline, rgba(255, 255, 255, 0.09));
  box-sizing: border-box;
  display: flex;
  flex-shrink: 0;
  height: 80px;
  justify-content: center;
  position: relative;
  border-radius: var(--pg-radiusPill, 999px);
  width: 80px;
}

._pc_AgentNode_span_80480e21_0 {
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none' stroke='%238f98a5' stroke-width='1.25' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 2.5 7.5 6 4 9.5'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  bottom: 100%;
  display: none;
  height: 12px;
  left: 50%;
  position: absolute;
  transform: translateX(-50%) rotate(90deg);
  width: 12px;
}

._pc_AgentNode_div_69ea7fe5_0.v-fromTop ._pc_AgentNode_span_80480e21_0 {
  display: block;
}

._pc_AgentNode_span_ea3bf385_0 {
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none' stroke='%238f98a5' stroke-width='1.25' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 2.5 7.5 6 4 9.5'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  display: none;
  height: 12px;
  position: absolute;
  right: 100%;
  top: 50%;
  transform: translateY(-50%);
  width: 12px;
}

._pc_AgentNode_div_69ea7fe5_0.v-fromLeft ._pc_AgentNode_span_ea3bf385_0 {
  display: block;
}

._pc_AgentNode_div_61739d5f_0 {
  align-items: center;
  background: var(--pg-bgWell, rgba(255, 255, 255, 0.04));
  border: 1px solid var(--pg-hairline, rgba(255, 255, 255, 0.09));
  box-sizing: border-box;
  display: flex;
  flex-shrink: 0;
  height: 58px;
  justify-content: center;
  border-radius: var(--pg-radiusPill, 999px);
  width: 58px;
}

._pc_AgentNode_div_d1272e33_0 {
  align-items: center;
  background: var(--pg-bgWell, rgba(255, 255, 255, 0.04));
  border: 1px solid var(--pg-borderStrong, rgba(255, 255, 255, 0.22));
  box-sizing: border-box;
  display: flex;
  flex-shrink: 0;
  height: 34px;
  justify-content: center;
  border-radius: var(--pg-radiusPill, 999px);
  width: 34px;
}

._pc_AgentNode_div_69ea7fe5_0.v-cool ._pc_AgentNode_div_d1272e33_0 {
  background: var(--pg-accentSoft, rgba(130, 174, 224, 0.12));
  border: 1px solid var(--pg-accentBorder, rgba(130, 174, 224, 0.36));
}

._pc_AgentNode_div_69ea7fe5_0.v-warm ._pc_AgentNode_div_d1272e33_0 {
  border: 1px solid var(--pg-border, rgba(255, 255, 255, 0.14));
}

._pc_AgentNode_span_8084a226_0 {
  align-items: center;
  background: var(--pg-inkSecondary, #d9dfe7);
  box-sizing: border-box;
  display: flex;
  flex-shrink: 0;
  height: 10px;
  justify-content: center;
  border-radius: var(--pg-radiusPill, 999px);
  width: 10px;
}

._pc_AgentNode_div_69ea7fe5_0.v-cool ._pc_AgentNode_span_8084a226_0 {
  background: var(--pg-accent, #b2d4fa);
}

._pc_AgentNode_div_69ea7fe5_0.v-warm ._pc_AgentNode_span_8084a226_0 {
  background: var(--pg-dotAsk, #e2b870);
}

._pc_AgentNode_div_69ea7fe5_0.v-neutral ._pc_AgentNode_span_8084a226_0 {
  background: var(--pg-inkPrimary, #eceff4);
}

._pc_AgentNode_div_3c12b5f9_0 {
  align-items: center;
  display: flex;
  flex-direction: column;
  gap: var(--pg-s0, 2px);
}

._pc_AgentNode_span_c71b0aad_0 {
  color: var(--pg-inkPrimary, #eceff4);
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textCaption, 14px);
  font-weight: 500;
}

._pc_AgentNode_span_12f3ac29_0 {
  color: var(--pg-inkSecondary, #d9dfe7);
  font-family: var(--pg-fontMono, "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace);
  font-size: var(--pg-textMicro, 13px);
}

._pc_Workspace_header_aeba0d17_0 {
  align-items: center;
  background: var(--pg-bgCanvas, #12151a);
  border-bottom: 1px solid var(--pg-hairline, rgba(255, 255, 255, 0.09));
  box-sizing: border-box;
  display: flex;
  gap: var(--pg-s3, 8px);
  justify-content: space-between;
  min-height: 56px;
  padding: 0 var(--pg-s5, 16px);
  position: relative;
  white-space: nowrap;
}

._pc_Workspace_div_7511d743_0 {
  align-items: center;
  display: flex;
  gap: var(--pg-s3, 8px);
  white-space: nowrap;
}

._pc_OrbitMark_span_66abeb76_0 {
  align-items: center;
  border: 1px solid var(--pg-border, rgba(255, 255, 255, 0.14));
  box-sizing: border-box;
  display: flex;
  flex-shrink: 0;
  height: 22px;
  justify-content: center;
  position: relative;
  border-radius: var(--pg-radiusPill, 999px);
  width: 22px;
}

._pc_OrbitMark_span_1db62067_0 {
  border: 1px solid var(--pg-inkSecondary, #d9dfe7);
  inset: 0;
  pointer-events: none;
  position: absolute;
  border-radius: var(--pg-radiusPill, 999px);
  transform: rotate(-32deg) scaleY(0.42);
}

._pc_OrbitMark_span_4b511a96_0 {
  align-items: center;
  background: var(--pg-inkPrimary, #eceff4);
  box-sizing: border-box;
  display: flex;
  flex-shrink: 0;
  height: 6px;
  justify-content: center;
  border-radius: var(--pg-radiusPill, 999px);
  width: 6px;
}

._pc_Workspace_span_a9d4aab7_0 {
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textBody, 15px);
  font-weight: 600;
  letter-spacing: -0.01em;
}

._pc_Workspace_span_221e5031_0 {
  background: var(--pg-borderStrong, rgba(255, 255, 255, 0.22));
  flex-shrink: 0;
  height: 14px;
  transform: rotate(18deg);
  width: 1px;
}

._pc_Workspace_span_1f54d4bd_0 {
  color: var(--pg-inkSecondary, #d9dfe7);
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textCaption, 14px);
}

._pc_Workspace_div_b42f80c1_0 {
  align-items: center;
  color: var(--pg-inkSecondary, #d9dfe7);
  display: flex;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textMicro, 13px);
  gap: var(--pg-s2, 6px);
  white-space: nowrap;
}

._pc_Workspace_span_03102283_0 {
  align-items: center;
  background: var(--pg-dotReady, #6ec498);
  box-sizing: border-box;
  display: flex;
  flex-shrink: 0;
  height: 6px;
  justify-content: center;
  border-radius: var(--pg-radiusPill, 999px);
  width: 6px;
}

._pc_Workspace_div_7517a887_0 {
  align-items: center;
  color: var(--pg-inkSecondary, #d9dfe7);
  display: flex;
  font-family: var(--pg-fontMono, "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace);
  font-size: var(--pg-textMicro, 13px);
  gap: var(--pg-s4, 12px);
  padding: var(--pg-s5, 16px);
  position: relative;
  white-space: nowrap;
}

._pc_Workspace_div_e5172e11_0 {
  align-items: center;
  background: var(--pg-bgSurface, #181b22);
  border: 1px solid var(--pg-hairline, rgba(255, 255, 255, 0.09));
  display: flex;
  border-radius: var(--pg-radiusMd, 12px);
}

._pc_Workspace_button_536ef307_0 {
  align-items: center;
  background: transparent;
  border: none;
  color: var(--pg-inkSecondary, #d9dfe7);
  cursor: pointer;
  display: inline-flex;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textTitle, 16px);
  font-weight: 400;
  justify-content: center;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  padding: 0;
  border-radius: var(--pg-radiusMd, 12px);
}

._pc_Workspace_div_8b3c8021_0:hover ._pc_Workspace_button_536ef307_0 {
  background: var(--pg-bgWellHover, rgba(255, 255, 255, 0.075));
  color: var(--pg-inkPrimary, #eceff4);
}

._pc_Workspace_div_8b3c8021_0:focus-visible ._pc_Workspace_button_536ef307_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: -2px;
}

._pc_Workspace_button_7d036d26_0 {
  align-items: center;
  background: transparent;
  border: none;
  color: var(--pg-inkSecondary, #d9dfe7);
  cursor: pointer;
  display: inline-flex;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textTitle, 16px);
  font-weight: 400;
  justify-content: center;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  padding: 0;
  border-radius: var(--pg-radiusMd, 12px);
}

._pc_Workspace_div_8b3c8021_0:hover ._pc_Workspace_button_7d036d26_0 {
  background: var(--pg-bgWellHover, rgba(255, 255, 255, 0.075));
  color: var(--pg-inkPrimary, #eceff4);
}

._pc_Workspace_div_8b3c8021_0:focus-visible ._pc_Workspace_button_7d036d26_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: -2px;
}

._pc_ThankYou_div_d74eed28_0 {
  display: flex;
  justify-content: center;
  left: var(--pg-s5, 16px);
  pointer-events: none;
  position: absolute;
  right: var(--pg-s5, 16px);
  top: var(--pg-s4, 12px);
}

._pc_SendFeedback_div_27f80551_0 {
  overflow: hidden;
  position: relative;
  border-radius: var(--pg-radiusLg, 16px);
}

._pc_SendFeedback_div_27f80551_0.v-dismissed ._pc_SendFeedback_div_d981bc97_0, ._pc_SendFeedback_div_27f80551_0:has(input[name=send-feedback]:checked, input[name=cancel-feedback]:checked) ._pc_SendFeedback_div_d981bc97_0 {
  display: none;
}

._pc_SendFeedback_div_da9f2191_0 {
  display: none;
}

._pc_SendFeedback_div_27f80551_0.v-dismissed ._pc_SendFeedback_div_da9f2191_0, ._pc_SendFeedback_div_27f80551_0:has(input[name=send-feedback]:checked, input[name=cancel-feedback]:checked) ._pc_SendFeedback_div_da9f2191_0 {
  display: block;
}

._pc_SendFeedback_div_403eb955_0 {
  align-items: center;
  background: var(--pg-bgScrim, rgba(10, 12, 16, 0.42));
  display: flex;
  inset: 0;
  justify-content: center;
  position: absolute;
}

._pc_SendFeedback_div_27f80551_0.v-dismissed ._pc_SendFeedback_div_403eb955_0, ._pc_SendFeedback_div_27f80551_0:has(input[name=send-feedback]:checked, input[name=cancel-feedback]:checked) ._pc_SendFeedback_div_403eb955_0 {
  display: none;
}

._pc_SendFeedback_div_f4c8e421_0 {
  max-width: 410px;
  width: 92%;
}

._pc_FeedbackComposer_div_ab1fdb75_0 {
  background: var(--pg-bgSurface, #181b22);
  border: 1px solid var(--pg-hairline, rgba(255, 255, 255, 0.09));
  box-sizing: border-box;
  color: var(--pg-inkPrimary, #eceff4);
  display: flex;
  flex-direction: column;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textBody, 15px);
  gap: var(--pg-s5, 16px);
  max-width: 410px;
  overflow: hidden;
  padding: var(--pg-s5, 16px);
  border-radius: var(--pg-radiusLg, 16px);
  box-shadow: 0 8px 28px var(--pg-shadowSoft, rgba(0, 0, 0, 0.34));
  width: 100%;
}

._pc_FeedbackComposer_h2_a580ef21_0 {
  color: var(--pg-inkPrimary, #eceff4);
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textHeading, 19px);
  font-weight: 600;
  line-height: 1.25;
  margin: 0;
}

._pc_FeedbackComposer_textarea_6a8c7b2f_0 {
  background: transparent;
  border: none;
  box-sizing: border-box;
  color: var(--pg-inkPrimary, #eceff4);
  display: block;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textBody, 15px);
  line-height: 1.5;
  margin: 0;
  min-height: 76px;
  outline: none;
  padding: var(--pg-s1, 4px) 0;
  border-radius: var(--pg-radiusXs, 4px);
  resize: none;
  width: 100%;
}

._pc_FeedbackComposer_div_ab1fdb75_0:focus-visible ._pc_FeedbackComposer_textarea_6a8c7b2f_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: 4px;
}

._pc_FeedbackComposer_textarea_6a8c7b2f_0::placeholder {
  color: var(--pg-inkMuted, #c6cfdc);
  opacity: 1;
}

._pc_FeedbackComposer_div_f7f872c7_0 {
  display: flex;
  gap: var(--pg-s3, 8px);
}

._pc_FeedbackComposer_div_ab1fdb75_0.v-strict ._pc_FeedbackComposer_div_f7f872c7_0 {
  display: none;
}

._pc_FeedbackComposer_div_acbd37b1_0 {
  background: var(--pg-bgCanvas, #12151a);
  border: 1px solid var(--pg-border, rgba(255, 255, 255, 0.14));
  box-sizing: border-box;
  flex: 1;
  height: 80px;
  min-width: 0;
  overflow: hidden;
  position: relative;
  border-radius: var(--pg-radiusSm, 8px);
}

._pc_FeedbackComposer_div_205037ba_0 {
  align-items: center;
  background: var(--pg-accentSoft, rgba(130, 174, 224, 0.12));
  border: 1px solid var(--pg-accentBorder, rgba(130, 174, 224, 0.36));
  bottom: var(--pg-s3, 8px);
  box-sizing: border-box;
  color: var(--pg-inkPrimary, #eceff4);
  display: flex;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textMicro, 13px);
  font-weight: 500;
  gap: var(--pg-s1, 4px);
  height: 32px;
  justify-content: center;
  left: var(--pg-s3, 8px);
  position: absolute;
  border-radius: var(--pg-radiusSm, 8px);
  right: var(--pg-s3, 8px);
  white-space: nowrap;
}

._pc_FeedbackComposer_svg_f706edd4_0 {
  display: block;
  flex-shrink: 0;
  height: 14px;
  width: 14px;
}

._pc_FeedbackComposer_span_4c126820_0 {
  align-items: center;
  background: var(--pg-markSolid, #b5452e);
  color: var(--pg-inkOnDark, #ffffff);
  display: flex;
  font-family: var(--pg-fontMono, "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace);
  font-size: var(--pg-textMicro, 13px);
  font-weight: 600;
  height: 20px;
  justify-content: center;
  left: var(--pg-s2, 6px);
  line-height: 1;
  position: absolute;
  border-radius: var(--pg-radiusPill, 999px);
  top: var(--pg-s2, 6px);
  width: 20px;
}

._pc_FeedbackComposer_div_4e381a64_0 {
  background: var(--pg-bgCanvas, #12151a);
  border: 1px solid var(--pg-border, rgba(255, 255, 255, 0.14));
  box-sizing: border-box;
  flex: 1;
  height: 80px;
  min-width: 0;
  overflow: hidden;
  position: relative;
  border-radius: var(--pg-radiusSm, 8px);
}

._pc_FeedbackComposer_span_753551b0_0 {
  align-items: center;
  background: var(--pg-markSolid, #b5452e);
  color: var(--pg-inkOnDark, #ffffff);
  display: flex;
  font-family: var(--pg-fontMono, "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace);
  font-size: var(--pg-textMicro, 13px);
  font-weight: 600;
  height: 20px;
  justify-content: center;
  left: var(--pg-s2, 6px);
  line-height: 1;
  position: absolute;
  border-radius: var(--pg-radiusPill, 999px);
  top: var(--pg-s2, 6px);
  width: 20px;
}

._pc_FeedbackComposer_div_a4e5fde4_0 {
  background: var(--pg-bgCanvas, #12151a);
  border: 1px solid var(--pg-border, rgba(255, 255, 255, 0.14));
  box-sizing: border-box;
  flex: 1;
  height: 80px;
  min-width: 0;
  overflow: hidden;
  position: relative;
  border-radius: var(--pg-radiusSm, 8px);
}

._pc_FeedbackComposer_div_f9d3dda4_0 {
  bottom: var(--pg-s3, 8px);
  display: flex;
  flex-direction: column;
  gap: var(--pg-s0, 2px);
  left: var(--pg-s3, 8px);
  position: absolute;
}

._pc_FeedbackComposer_span_db458577_0 {
  color: var(--pg-inkMuted, #c6cfdc);
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textMicro, 13px);
  line-height: 16px;
  white-space: nowrap;
}

._pc_FeedbackComposer_span_862b99ee_0 {
  color: var(--pg-inkMuted, #c6cfdc);
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textMicro, 13px);
  font-family: var(--pg-fontMono, "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace);
  line-height: 16px;
  white-space: nowrap;
}

._pc_FeedbackComposer_span_06a9fc08_0 {
  align-items: center;
  background: var(--pg-markSolid, #b5452e);
  color: var(--pg-inkOnDark, #ffffff);
  display: flex;
  font-family: var(--pg-fontMono, "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace);
  font-size: var(--pg-textMicro, 13px);
  font-weight: 600;
  height: 20px;
  justify-content: center;
  left: var(--pg-s2, 6px);
  line-height: 1;
  position: absolute;
  border-radius: var(--pg-radiusPill, 999px);
  top: var(--pg-s2, 6px);
  width: 20px;
}

._pc_FeedbackComposer_p_12d3fdc3_0 {
  background: var(--pg-markSoft, rgba(228, 132, 110, 0.12));
  border: 1px solid var(--pg-markBorder, rgba(228, 132, 110, 0.4));
  color: var(--pg-inkPrimary, #eceff4);
  display: none;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textCaption, 14px);
  font-weight: 500;
  line-height: 1.4;
  margin: 0;
  padding: var(--pg-s3, 8px) var(--pg-s4, 12px);
  border-radius: var(--pg-radiusSm, 8px);
}

._pc_FeedbackComposer_div_ab1fdb75_0.v-hasError ._pc_FeedbackComposer_p_12d3fdc3_0 {
  display: block;
}

._pc_FeedbackComposer_div_be870d19_0 {
  align-items: center;
  display: flex;
  gap: var(--pg-s3, 8px);
  justify-content: flex-end;
}

._pc_FeedbackComposer_label_2ef25c67_0 {
  align-items: center;
  background: transparent;
  border: 1px solid transparent;
  box-sizing: border-box;
  color: var(--pg-inkSecondary, #d9dfe7);
  cursor: pointer;
  display: inline-flex;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textBody, 15px);
  font-weight: 500;
  gap: var(--pg-s1, 4px);
  justify-content: center;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  padding: 0 var(--pg-s3, 8px);
  position: relative;
  border-radius: var(--pg-radiusMd, 12px);
  white-space: nowrap;
}

._pc_FeedbackComposer_div_ab1fdb75_0:hover ._pc_FeedbackComposer_label_2ef25c67_0 {
  background: var(--pg-bgWellHover, rgba(255, 255, 255, 0.075));
  color: var(--pg-inkPrimary, #eceff4);
}

._pc_FeedbackComposer_div_ab1fdb75_0:focus-visible ._pc_FeedbackComposer_label_2ef25c67_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: -2px;
}

._pc_FeedbackComposer_div_ab1fdb75_0.v-cancelFocused ._pc_FeedbackComposer_label_2ef25c67_0, ._pc_FeedbackComposer_div_ab1fdb75_0:has(input[name=cancel-feedback]:focus-visible) ._pc_FeedbackComposer_label_2ef25c67_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: -2px;
}

._pc_FeedbackComposer_input_93fe86d3_0 {
  cursor: pointer;
  height: 100%;
  inset: 0;
  margin: 0;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  opacity: 0;
  position: absolute;
  width: 100%;
}

._pc_FeedbackComposer_label_ee7d7c6b_0 {
  align-items: center;
  background: var(--pg-inkPrimary, #eceff4);
  border: 1px solid transparent;
  box-sizing: border-box;
  color: var(--pg-inkOnSolid, #08090a);
  cursor: pointer;
  display: inline-flex;
  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
  font-size: var(--pg-textBody, 15px);
  font-weight: 500;
  justify-content: center;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  padding: 0 var(--pg-s6, 20px);
  position: relative;
  border-radius: var(--pg-radiusMd, 12px);
  white-space: nowrap;
}

._pc_FeedbackComposer_div_ab1fdb75_0:hover ._pc_FeedbackComposer_label_ee7d7c6b_0 {
  background: var(--pg-solidHover, #ffffff);
}

._pc_FeedbackComposer_div_ab1fdb75_0:focus-visible ._pc_FeedbackComposer_label_ee7d7c6b_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: 2px;
}

._pc_FeedbackComposer_div_ab1fdb75_0.v-sendFocused ._pc_FeedbackComposer_label_ee7d7c6b_0, ._pc_FeedbackComposer_div_ab1fdb75_0:has(input[name=send-feedback]:focus-visible) ._pc_FeedbackComposer_label_ee7d7c6b_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: 2px;
}

._pc_FeedbackComposer_div_ab1fdb75_0.v-requireComment.v-blank ._pc_FeedbackComposer_label_ee7d7c6b_0, ._pc_FeedbackComposer_div_ab1fdb75_0.v-requireComment:has(textarea:placeholder-shown) ._pc_FeedbackComposer_label_ee7d7c6b_0 {
  background: var(--pg-bgWell, rgba(255, 255, 255, 0.04));
  color: var(--pg-inkMuted, #c6cfdc);
  pointer-events: none;
}

._pc_FeedbackComposer_input_bc021404_0 {
  cursor: pointer;
  height: 100%;
  inset: 0;
  margin: 0;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  opacity: 0;
  position: absolute;
  width: 100%;
}

._pc_FeedbackComposer_div_ab1fdb75_0.v-requireComment.v-blank ._pc_FeedbackComposer_input_bc021404_0, ._pc_FeedbackComposer_div_ab1fdb75_0.v-requireComment:has(textarea:placeholder-shown) ._pc_FeedbackComposer_input_bc021404_0 {
  display: none;
}

._pc_SendFeedback_div_2f4ee4a0_0 {
  display: none;
  justify-content: center;
  left: var(--pg-s5, 16px);
  pointer-events: none;
  position: absolute;
  right: var(--pg-s5, 16px);
  top: var(--pg-s4, 12px);
}

._pc_SendFeedback_div_27f80551_0.v-sent ._pc_SendFeedback_div_2f4ee4a0_0, ._pc_SendFeedback_div_27f80551_0:has(input[name=send-feedback]:checked) ._pc_SendFeedback_div_2f4ee4a0_0 {
  display: flex;
}

._pc_PrivateDraft_div_5906a11e_0 {
  overflow: hidden;
  position: relative;
  border-radius: var(--pg-radiusLg, 16px);
}

._pc_PrivateDraft_div_0e6d4452_0 {
  align-items: center;
  background: var(--pg-bgScrim, rgba(10, 12, 16, 0.42));
  display: flex;
  inset: 0;
  justify-content: center;
  position: absolute;
}

._pc_PrivateDraft_div_5906a11e_0.v-dismissed ._pc_PrivateDraft_div_0e6d4452_0, ._pc_PrivateDraft_div_5906a11e_0:has(input[name=send-feedback]:checked, input[name=cancel-feedback]:checked) ._pc_PrivateDraft_div_0e6d4452_0 {
  display: none;
}

._pc_PrivateDraft_div_bd9b82ab_0 {
  max-width: 410px;
  width: 92%;
}

._pc_PrivateDraft_div_1671cf91_0 {
  display: none;
  justify-content: center;
  left: var(--pg-s5, 16px);
  pointer-events: none;
  position: absolute;
  right: var(--pg-s5, 16px);
  top: var(--pg-s4, 12px);
}

._pc_PrivateDraft_div_5906a11e_0.v-sent ._pc_PrivateDraft_div_1671cf91_0, ._pc_PrivateDraft_div_5906a11e_0:has(input[name=send-feedback]:checked) ._pc_PrivateDraft_div_1671cf91_0 {
  display: flex;
}

._pc_TapToReport_div_b3e9121c_0 {
  overflow: hidden;
  position: relative;
  border-radius: var(--pg-radiusLg, 16px);
}

._pc_TapToReport_div_b3e9121c_0.v-exited ._pc_TapToReport_div_7e1eea2b_0, ._pc_TapToReport_div_b3e9121c_0:has(input[name=exit-mode]:checked) ._pc_TapToReport_div_7e1eea2b_0 {
  display: none;
}

._pc_TapToReport_div_74c6713f_0 {
  inset: 0;
  position: absolute;
  border-radius: var(--pg-radiusLg, 16px);
}

._pc_TapToReport_div_b3e9121c_0.v-startFocused ._pc_TapToReport_div_74c6713f_0, ._pc_TapToReport_div_b3e9121c_0:has(input[name=start-comment]:focus-visible) ._pc_TapToReport_div_74c6713f_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: -2px;
}

._pc_TapToReport_div_b3e9121c_0.v-started ._pc_TapToReport_div_74c6713f_0, ._pc_TapToReport_div_b3e9121c_0:has(input[name=start-comment]:checked) ._pc_TapToReport_div_74c6713f_0 {
  display: none;
}

._pc_TapToReport_input_c57cfd8e_0 {
  cursor: crosshair;
  height: 100%;
  inset: 0;
  margin: 0;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  opacity: 0;
  position: absolute;
  width: 100%;
}

._pc_TapToReport_form_29100cf4_0 {
  display: none;
  margin: 0;
}

._pc_TapToReport_div_b3e9121c_0.v-started ._pc_TapToReport_form_29100cf4_0, ._pc_TapToReport_div_b3e9121c_0:has(input[name=start-comment]:checked) ._pc_TapToReport_form_29100cf4_0 {
  display: block;
}

._pc_TapToReport_div_9b9d0b73_0 {
  align-items: center;
  background: var(--pg-bgScrim, rgba(10, 12, 16, 0.42));
  display: flex;
  inset: 0;
  justify-content: center;
  position: absolute;
}

._pc_TapToReport_div_b3e9121c_0.v-dismissed ._pc_TapToReport_div_9b9d0b73_0, ._pc_TapToReport_div_b3e9121c_0:has(input[name=send-feedback]:checked, input[name=cancel-feedback]:checked) ._pc_TapToReport_div_9b9d0b73_0 {
  display: none;
}

._pc_TapToReport_div_8a31e684_0 {
  max-width: 410px;
  width: 92%;
}

._pc_TapToReport_div_33c95b66_0 {
  display: none;
  inset: 0;
  position: absolute;
  border-radius: var(--pg-radiusLg, 16px);
}

._pc_TapToReport_div_b3e9121c_0.v-dismissed ._pc_TapToReport_div_33c95b66_0, ._pc_TapToReport_div_b3e9121c_0:has(input[name=send-feedback]:checked, input[name=cancel-feedback]:checked) ._pc_TapToReport_div_33c95b66_0 {
  display: block;
}

._pc_TapToReport_div_b3e9121c_0.v-againFocused ._pc_TapToReport_div_33c95b66_0, ._pc_TapToReport_div_b3e9121c_0:has(button[type=reset]:focus-visible) ._pc_TapToReport_div_33c95b66_0 {
  outline: 2px solid var(--pg-accent, #b2d4fa);
  outline-offset: -2px;
}

._pc_TapToReport_button_6e36afed_0 {
  cursor: crosshair;
  height: 100%;
  inset: 0;
  margin: 0;
  min-height: var(--pg-hitTarget, 44px);
  min-width: var(--pg-hitTarget, 44px);
  opacity: 0;
  position: absolute;
  width: 100%;
}

._pc_TapToReport_div_bb844680_0 {
  display: flex;
  justify-content: center;
  left: var(--pg-s5, 16px);
  pointer-events: none;
  position: absolute;
  right: var(--pg-s5, 16px);
  top: var(--pg-s4, 12px);
}

._pc_TapToReport_div_b3e9121c_0.v-promptHidden ._pc_TapToReport_div_bb844680_0, ._pc_TapToReport_div_b3e9121c_0:has(input[name=start-comment]:checked):not(:has(input[name=cancel-feedback]:checked)) ._pc_TapToReport_div_bb844680_0 {
  display: none;
}

._pc_TapToReport_div_c7cdee2f_0 {
  display: none;
  justify-content: center;
  left: var(--pg-s5, 16px);
  pointer-events: none;
  position: absolute;
  right: var(--pg-s5, 16px);
  top: var(--pg-s4, 12px);
}

._pc_TapToReport_div_b3e9121c_0.v-sent ._pc_TapToReport_div_c7cdee2f_0, ._pc_TapToReport_div_b3e9121c_0:has(input[name=send-feedback]:checked) ._pc_TapToReport_div_c7cdee2f_0 {
  display: flex;
}

._pc_TapToReport_div_063e3e80_0 {
  display: none;
}

._pc_TapToReport_div_b3e9121c_0.v-exited ._pc_TapToReport_div_063e3e80_0, ._pc_TapToReport_div_b3e9121c_0:has(input[name=exit-mode]:checked) ._pc_TapToReport_div_063e3e80_0 {
  display: block;
}

.pc-s-981e1945.pc-s-981e1945 {
  overflow-x: hidden;
}

.pc-s-211329dc.pc-s-211329dc {
  overflow-y: hidden;
}

.pc-s-4e6f52b7.pc-s-4e6f52b7 {
  border-top-left-radius: var(--pg-radiusLg, 16px);
}

.pc-s-ac0186d2.pc-s-ac0186d2 {
  border-top-right-radius: var(--pg-radiusLg, 16px);
}

.pc-s-8c7af4cc.pc-s-8c7af4cc {
  border-bottom-right-radius: var(--pg-radiusLg, 16px);
}

.pc-s-45124809.pc-s-45124809 {
  border-bottom-left-radius: var(--pg-radiusLg, 16px);
}

.pc-s-e5a95f7d.pc-s-e5a95f7d {
  background-repeat: no-repeat;
}

.pc-s-9a91956a.pc-s-9a91956a {
  background-size: 100% 100%;
}

.pc-s-c555130f.pc-s-c555130f {
  display: block;
}

.pc-s-7721ae9f.pc-s-7721ae9f {
  flex-shrink: 0;
}

.pc-s-047da4d2.pc-s-047da4d2 {
  height: 16px;
}

.pc-s-ff118023.pc-s-ff118023 {
  width: 16px;
}

.pc-s-4a066d9a.pc-s-4a066d9a {
  bottom: var(--pg-s6, 20px);
}

.pc-s-af58a838.pc-s-af58a838 {
  position: absolute;
}

.pc-s-a21bc899.pc-s-a21bc899 {
  right: var(--pg-s6, 20px);
}

.pc-s-f47d43c9.pc-s-f47d43c9 {
  transform: translate(-50%, -50%);
}

.pc-s-e33962fd.pc-s-e33962fd {
  align-items: center;
}

.pc-s-cba871d4.pc-s-cba871d4 {
  background: var(--pg-markSolid, #b5452e);
}

.pc-s-cf9a86d9.pc-s-cf9a86d9 {
  color: var(--pg-inkOnDark, #ffffff);
}

.pc-s-686bfc4d.pc-s-686bfc4d {
  display: flex;
}

.pc-s-12a0ff15.pc-s-12a0ff15 {
  font-family: var(--pg-fontMono, "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace);
}

.pc-s-8fcedd96.pc-s-8fcedd96 {
  font-size: var(--pg-textMicro, 13px);
}

.pc-s-8851f402.pc-s-8851f402 {
  font-weight: 600;
}

.pc-s-56e6aa2f.pc-s-56e6aa2f {
  height: 24px;
}

.pc-s-fb9a1ec9.pc-s-fb9a1ec9 {
  justify-content: center;
}

.pc-s-382f29e9.pc-s-382f29e9 {
  border-top-left-radius: var(--pg-radiusPill, 999px);
}

.pc-s-c6a24eb2.pc-s-c6a24eb2 {
  border-top-right-radius: var(--pg-radiusPill, 999px);
}

.pc-s-4aac54e0.pc-s-4aac54e0 {
  border-bottom-right-radius: var(--pg-radiusPill, 999px);
}

.pc-s-ed6c3f6f.pc-s-ed6c3f6f {
  border-bottom-left-radius: var(--pg-radiusPill, 999px);
}

.pc-s-68a854c2.pc-s-68a854c2 {
  width: 24px;
}

.pc-s-af22a847.pc-s-af22a847 {
  background: var(--pg-bgScrim, rgba(10, 12, 16, 0.42));
}

.pc-s-8193127b.pc-s-8193127b {
  top: 0;
}

.pc-s-bcbbd74a.pc-s-bcbbd74a {
  right: 0;
}

.pc-s-262195a3.pc-s-262195a3 {
  bottom: 0;
}

.pc-s-4a72b9d9.pc-s-4a72b9d9 {
  left: 0;
}

@keyframes pc_blend_PointCue_0 {
  0% {
    transform: translateY(-10px);
  }
  100% {
    transform: translateY(0px);
  }
}
`;

// raw-css:/Users/craig/Developer/fourthplaces/paraglide/packages/overlay/src/pc/runtime.pc.css
var runtime_pc_default = ':root {\n  --pg-bgApp: #0e1014;\n  --pg-bgCanvas: #12151a;\n  --pg-bgSurface: #181b22;\n  --pg-bgSubtle: #14171d;\n  --pg-bgWell: rgba(255, 255, 255, 0.04);\n  --pg-bgWellHover: rgba(255, 255, 255, 0.075);\n  --pg-bgWellActive: rgba(255, 255, 255, 0.11);\n  --pg-bgScrim: rgba(10, 12, 16, 0.42);\n  --pg-bgFrost: rgba(24, 27, 34, 0.94);\n  --pg-cueSurface: #354f6c;\n  --pg-hairline: rgba(255, 255, 255, 0.09);\n  --pg-border: rgba(255, 255, 255, 0.14);\n  --pg-borderStrong: rgba(255, 255, 255, 0.22);\n  --pg-shadowSoft: rgba(0, 0, 0, 0.34);\n  --pg-shadowFloat: rgba(0, 0, 0, 0.46);\n  --pg-inkPrimary: #eceff4;\n  --pg-inkSecondary: #d9dfe7;\n  --pg-inkMuted: #c6cfdc;\n  --pg-inkOnDark: #ffffff;\n  --pg-inkOnSolid: #08090a;\n  --pg-accent: #b2d4fa;\n  --pg-accentSoft: rgba(130, 174, 224, 0.12);\n  --pg-accentBorder: rgba(130, 174, 224, 0.36);\n  --pg-markSolid: #b5452e;\n  --pg-markInk: #e4846e;\n  --pg-markSoft: rgba(228, 132, 110, 0.12);\n  --pg-markBorder: rgba(228, 132, 110, 0.4);\n  --pg-redactFill: #000000;\n  --pg-redactBorder: rgba(236, 239, 244, 0.24);\n  --pg-dotReady: #6ec498;\n  --pg-dotAsk: #e2b870;\n  --pg-dotStrict: #bda3e6;\n  --pg-solidHover: #ffffff;\n  --pg-fontSans: "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;\n  --pg-fontMono: "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace;\n  --pg-fontEditorial: Georgia, "Times New Roman", serif;\n  --pg-textMicro: 13px;\n  --pg-textCaption: 14px;\n  --pg-textBody: 15px;\n  --pg-textTitle: 16px;\n  --pg-textHeading: 19px;\n  --pg-s0: 2px;\n  --pg-s1: 4px;\n  --pg-s2: 6px;\n  --pg-s3: 8px;\n  --pg-s4: 12px;\n  --pg-s5: 16px;\n  --pg-s6: 20px;\n  --pg-s7: 24px;\n  --pg-s8: 32px;\n  --pg-radiusXs: 4px;\n  --pg-radiusSm: 8px;\n  --pg-radiusMd: 12px;\n  --pg-radiusLg: 16px;\n  --pg-radiusPill: 999px;\n  --pg-hitTarget: 44px;\n  --pg-zPin: 2;\n  --pg-zDock: 3;\n  --pg-zNote: 4;\n  --pg-zScrim: 5;\n  --pg-zOverlay: 2147483640;\n}\n\n:root[data-pc-variant~="light"], :host([data-pc-variant~="light"]), [data-pc-variant~="light"] {\n  --pg-bgApp: #f3f1ec;\n  --pg-bgCanvas: #f7f6f2;\n  --pg-bgSurface: #ffffff;\n  --pg-bgSubtle: #f5f3ee;\n  --pg-bgWell: rgba(22, 25, 32, 0.04);\n  --pg-bgWellHover: rgba(22, 25, 32, 0.075);\n  --pg-bgWellActive: rgba(22, 25, 32, 0.11);\n  --pg-bgScrim: rgba(22, 25, 32, 0.22);\n  --pg-bgFrost: rgba(255, 255, 255, 0.94);\n  --pg-cueSurface: #deecfb;\n  --pg-hairline: rgba(22, 25, 32, 0.08);\n  --pg-border: rgba(22, 25, 32, 0.13);\n  --pg-borderStrong: rgba(22, 25, 32, 0.22);\n  --pg-shadowSoft: rgba(22, 25, 32, 0.08);\n  --pg-shadowFloat: rgba(22, 25, 32, 0.14);\n  --pg-inkPrimary: #191c23;\n  --pg-inkSecondary: #393d44;\n  --pg-inkMuted: #44474f;\n  --pg-inkOnDark: #ffffff;\n  --pg-inkOnSolid: #ffffff;\n  --pg-accent: #24558f;\n  --pg-accentSoft: rgba(36, 85, 143, 0.09);\n  --pg-accentBorder: rgba(36, 85, 143, 0.3);\n  --pg-markSolid: #a83c26;\n  --pg-markInk: #a83c26;\n  --pg-markSoft: rgba(168, 60, 38, 0.09);\n  --pg-markBorder: rgba(168, 60, 38, 0.32);\n  --pg-redactFill: #000000;\n  --pg-redactBorder: rgba(25, 28, 35, 0.35);\n  --pg-dotReady: #1e6e45;\n  --pg-dotAsk: #8f5b12;\n  --pg-dotStrict: #5e3b94;\n  --pg-solidHover: #2a2f3b;\n}\n\n._pc_OverlayRoot_div_93d79a05_0 {\n  color: var(--pg-inkPrimary, #eceff4);\n  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);\n  font-size: var(--pg-textBody, 15px);\n  inset: 0;\n  pointer-events: none;\n  position: fixed;\n  z-index: var(--pg-zOverlay, 2147483640);\n}\n\n._pc_CaptureShield_div_5257911f_0 {\n  cursor: crosshair;\n  inset: 0;\n  pointer-events: auto;\n  position: fixed;\n}\n\n._pc_HoverHighlight_div_2e5e781c_0 {\n  background: var(--pg-accentSoft, rgba(130, 174, 224, 0.12));\n  box-sizing: border-box;\n  outline: 1px solid var(--pg-accent, #b2d4fa);\n  pointer-events: none;\n  position: fixed;\n  border-radius: var(--pg-radiusSm, 8px);\n}\n\n._pc_DoodleLayer_svg_b0e99e58_0 {\n  color: var(--pg-markInk, #e4846e);\n  height: 100%;\n  inset: 0;\n  pointer-events: none;\n  position: fixed;\n  width: 100%;\n}\n\n:host([data-pc-variant~="light"]) ._pc_DoodleLayer_svg_b0e99e58_0, [data-pc-variant~="light"] ._pc_DoodleLayer_svg_b0e99e58_0 {\n  color: var(--pg-markSolid, #b5452e);\n}\n\n._pc_RedactionBox_div_12ff73df_0 {\n  background: var(--pg-redactFill, #000000);\n  border: 1px solid var(--pg-redactBorder, rgba(236, 239, 244, 0.24));\n  box-sizing: border-box;\n  pointer-events: none;\n  position: fixed;\n  border-radius: var(--pg-radiusXs, 4px);\n}\n\n._pc_CornerDock_div_edd97e14_0 {\n  bottom: var(--pg-s6, 20px);\n  pointer-events: auto;\n  position: fixed;\n  right: var(--pg-s6, 20px);\n  z-index: var(--pg-zDock, 3);\n}\n\n._pc_CueDock_div_dfa59196_0 {\n  display: flex;\n  justify-content: center;\n  left: var(--pg-s5, 16px);\n  pointer-events: none;\n  position: fixed;\n  right: var(--pg-s5, 16px);\n  top: var(--pg-s4, 12px);\n  z-index: var(--pg-zDock, 3);\n}\n\n._pc_PinDock_div_a450fa02_0 {\n  pointer-events: auto;\n  position: fixed;\n  transform: translate(-50%, -50%);\n  z-index: var(--pg-zPin, 2);\n}\n\n._pc_NoteDock_div_03353635_0 {\n  max-width: "calc(100vw - 24px)";\n  pointer-events: auto;\n  position: fixed;\n  width: 344px;\n  z-index: var(--pg-zNote, 4);\n}\n\n._pc_ComposerScrim_div_40f922e9_0 {\n  align-items: center;\n  background: var(--pg-bgScrim, rgba(10, 12, 16, 0.42));\n  display: flex;\n  inset: 0;\n  justify-content: center;\n  pointer-events: auto;\n  position: fixed;\n  z-index: var(--pg-zScrim, 5);\n}\n\n._pc_ComposerScrim_div_d979b915_0 {\n  max-width: 410px;\n  width: 92%;\n}\n\n._pc_SpotThumb_div_28a2ca7d_0 {\n  background: var(--pg-bgCanvas, #12151a);\n  border: 1px solid var(--pg-border, rgba(255, 255, 255, 0.14));\n  box-sizing: border-box;\n  flex: 1;\n  height: 80px;\n  min-width: 0;\n  overflow: hidden;\n  position: relative;\n  border-radius: var(--pg-radiusSm, 8px);\n}\n\n._pc_SpotThumb_div_66728ba5_0 {\n  bottom: var(--pg-s3, 8px);\n  display: flex;\n  flex-direction: column;\n  gap: var(--pg-s0, 2px);\n  left: var(--pg-s3, 8px);\n  overflow: hidden;\n  position: absolute;\n  right: var(--pg-s3, 8px);\n}\n\n._pc_SpotThumb_span_1c9dbb8b_0 {\n  align-items: center;\n  background: var(--pg-accentSoft, rgba(130, 174, 224, 0.12));\n  border: 1px solid var(--pg-accentBorder, rgba(130, 174, 224, 0.36));\n  box-sizing: border-box;\n  color: var(--pg-inkPrimary, #eceff4);\n  display: flex;\n  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);\n  font-size: var(--pg-textMicro, 13px);\n  font-weight: 500;\n  height: 28px;\n  overflow: hidden;\n  padding: 0 var(--pg-s2, 6px);\n  border-radius: var(--pg-radiusSm, 8px);\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n._pc_SpotThumb_span_5ffe1e56_0 {\n  color: var(--pg-inkMuted, #c6cfdc);\n  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);\n  font-size: var(--pg-textMicro, 13px);\n  font-family: var(--pg-fontMono, "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace);\n  line-height: 16px;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n._pc_SpotThumb_span_d032686b_0 {\n  align-items: center;\n  background: var(--pg-markSolid, #b5452e);\n  color: var(--pg-inkOnDark, #ffffff);\n  display: flex;\n  font-family: var(--pg-fontMono, "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, monospace);\n  font-size: var(--pg-textMicro, 13px);\n  font-weight: 600;\n  height: 20px;\n  justify-content: center;\n  left: var(--pg-s2, 6px);\n  line-height: 1;\n  position: absolute;\n  border-radius: var(--pg-radiusPill, 999px);\n  top: var(--pg-s2, 6px);\n  width: 20px;\n}\n\n._pc_DemoPageShell_div_6210fff3_0 {\n  background: var(--pg-bgCanvas, #12151a);\n  box-sizing: border-box;\n  color: var(--pg-inkPrimary, #eceff4);\n  display: flex;\n  font-family: var(--pg-fontSans, "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);\n  font-size: var(--pg-textBody, 15px);\n  inset: 0;\n  justify-content: center;\n  overflow: auto;\n  overscroll-behavior: contain;\n  position: fixed;\n}\n\n._pc_DemoPageShell_div_00681c79_0 {\n  max-width: 960px;\n  width: 100%;\n}\n';

// src/pc/paraglide.pc.dom.mjs
var _EMPTY = Object.freeze({});
var _t_Step1_AmbientCorner = tpl('<div class="_pc_Step1_AmbientCorner_div_8ec500b1_0"><div class="_pc_ResearchPage_div_fe4ec08c_0 _pc_inst_67363087_0 v-idle"><header class="_pc_ResearchPage_header_c05acfa4_0"><div class="_pc_ResearchPage_div_12d3206b_0"><svg class="_pc_OmonoMark_svg_4d441e85_0 _pc_inst_c6859d21_0" aria-hidden="true" fill="none" stroke="currentColor" viewBox="0 0 28 28"><circle class="_pc_OmonoMark_circle_0e73ecbd_0" cx="14" cy="14" r="12.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_04eff5d3_0" cx="14" cy="14" r="8.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_21462c16_0" cx="14" cy="14" r="4.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_459a18f9_0" cx="14" cy="14" fill="currentColor" r="1.5" stroke="none"></circle></svg><span class="_pc_ResearchPage_span_4d6a47d4_0">Omono</span></div><button class="_pc_ResearchPage_button_56ef2276_0" aria-label="Open library" type="button"><svg class="_pc_LibraryIcon_svg_6fcf93f0_0 _pc_inst_89ac1779_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.4" viewBox="0 0 24 24"><path class="_pc_LibraryIcon_path_563b940a_0" d="M4 4v16M8 8v12M12 6v14M16 6l4 14"></path></svg></button></header><p class="_pc_ResearchPage_p_98fcd3b5_0">FIELD NOTES   /   04</p><h1 class="_pc_ResearchPage_h1_410b814d_0">Transit Corridor</h1><div class="_pc_ResearchPage_div_f711cdcc_0" aria-hidden="true"></div><div class="_pc_ResearchPage_div_b573c056_0"><button class="_pc_ResearchPage_button_f413ec07_0" type="button"><svg class="_pc_PanesIcon_svg_e17cb3f8_0 _pc_inst_7b4eb771_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.2" viewBox="0 0 16 16"><path class="_pc_PanesIcon_path_d72123ad_0" d="M2 3h12v10H2zM8 3v10"></path></svg><span class="_pc_ResearchPage_span_89ee12c9_0">Compare</span></button></div><div class="_pc_ResearchPage_div_c6cc0fc9_0"><div class="_pc_ResearchPage_div_ebf47a6e_0"><div class="_pc_CorridorMap_div_55082f3b_0 _pc_inst_82e42069_0" aria-label="Map of the proposed Nicollet transit alignment crossing the Mississippi" role="img"></div></div><div class="_pc_ResearchPage_div_7ce33345_0"></div></div><div class="_pc_ResearchPage_div_2c99eaf7_0"><p class="_pc_ResearchPage_p_39413756_0">Fig. 01    Proposed alignment</p><span class="_pc_ResearchPage_span_570350fc_0">1 source</span></div><article class="_pc_ResearchPage_article_7895ca6d_0"><h2 class="_pc_ResearchPage_h2_78774513_0">A new route through Nicollet</h2><p class="_pc_ResearchPage_p_6b13971d_0">The Metro Council approved a route along Nicollet Avenue, placing seven stations within a short walk of the south side.</p><p class="_pc_ResearchPage_p_81678c3c_0">City Clerk filing 8841 \xB7 12 Nov 2026</p></article></div><div class="_pc_Step1_AmbientCorner_div_c3ce726e_0"><button class="_pc_CornerTrigger_button_0cb4f52a_0 _pc_inst_50da9773_0" aria-haspopup="dialog" type="button"><span class="_pc_CornerTrigger_span_94ee553e_0" aria-hidden="true"></span><span class="_pc_CornerTrigger_span_2585638c_0">Feedback</span></button></div></div>', false);
var _t_PointToComment = tpl('<div class="_pc_PointToComment_div_ab6c0fa4_0"><div class="_pc_ResearchPage_div_fe4ec08c_0 _pc_inst_db62ab99_0 v-pointing"><header class="_pc_ResearchPage_header_c05acfa4_0"><div class="_pc_ResearchPage_div_12d3206b_0"><svg class="_pc_OmonoMark_svg_4d441e85_0 _pc_inst_c6859d21_0" aria-hidden="true" fill="none" stroke="currentColor" viewBox="0 0 28 28"><circle class="_pc_OmonoMark_circle_0e73ecbd_0" cx="14" cy="14" r="12.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_04eff5d3_0" cx="14" cy="14" r="8.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_21462c16_0" cx="14" cy="14" r="4.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_459a18f9_0" cx="14" cy="14" fill="currentColor" r="1.5" stroke="none"></circle></svg><span class="_pc_ResearchPage_span_4d6a47d4_0">Omono</span></div><button class="_pc_ResearchPage_button_56ef2276_0" aria-label="Open library" type="button"><svg class="_pc_LibraryIcon_svg_6fcf93f0_0 _pc_inst_89ac1779_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.4" viewBox="0 0 24 24"><path class="_pc_LibraryIcon_path_563b940a_0" d="M4 4v16M8 8v12M12 6v14M16 6l4 14"></path></svg></button></header><p class="_pc_ResearchPage_p_98fcd3b5_0">FIELD NOTES   /   04</p><h1 class="_pc_ResearchPage_h1_410b814d_0">Transit Corridor</h1><div class="_pc_ResearchPage_div_f711cdcc_0" aria-hidden="true"></div><div class="_pc_ResearchPage_div_b573c056_0"><button class="_pc_ResearchPage_button_f413ec07_0" type="button"><svg class="_pc_PanesIcon_svg_e17cb3f8_0 _pc_inst_7b4eb771_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.2" viewBox="0 0 16 16"><path class="_pc_PanesIcon_path_d72123ad_0" d="M2 3h12v10H2zM8 3v10"></path></svg><span class="_pc_ResearchPage_span_89ee12c9_0">Compare</span></button></div><div class="_pc_ResearchPage_div_c6cc0fc9_0"><div class="_pc_ResearchPage_div_ebf47a6e_0"><div class="_pc_CorridorMap_div_55082f3b_0 _pc_inst_82e42069_0" aria-label="Map of the proposed Nicollet transit alignment crossing the Mississippi" role="img"></div></div><div class="_pc_ResearchPage_div_7ce33345_0"></div></div><div class="_pc_ResearchPage_div_2c99eaf7_0"><p class="_pc_ResearchPage_p_39413756_0">Fig. 01    Proposed alignment</p><span class="_pc_ResearchPage_span_570350fc_0">1 source</span></div><article class="_pc_ResearchPage_article_7895ca6d_0"><h2 class="_pc_ResearchPage_h2_78774513_0">A new route through Nicollet</h2><p class="_pc_ResearchPage_p_6b13971d_0">The Metro Council approved a route along Nicollet Avenue, placing seven stations within a short walk of the south side.</p><p class="_pc_ResearchPage_p_81678c3c_0">City Clerk filing 8841 \xB7 12 Nov 2026</p></article></div><label class="_pc_PointToComment_label_c71408d0_0"><input class="_pc_PointToComment_input_49f29348_0" aria-label="Comment on Compare" name="point-compare" type="checkbox"></label><div class="_pc_PointToComment_div_b7dff508_0"><div class="_pc_PointCue_div_f4a3fb0c_0 _pc_inst_4fc0f0bc_0" role="status"><svg class="_pc_PointCue_svg_7dde3a9e_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.4" viewBox="0 0 16 16"><path class="_pc_PointCue_path_e338d847_0" d="M3 2.5 13 6.8 8.8 8.6 7 12.8Z"></path></svg><span class="_pc_PointCue_span_3e4eefc1_0">Select a spot to leave a comment.</span><label class="_pc_PointCue_label_11d2f1ad_0"><input class="_pc_PointCue_input_bc99d06f_0" aria-label="Exit feedback mode" name="exit-mode" type="checkbox"><span class="_pc_PointCue_span_7287ec20_0" aria-hidden="true">\xD7</span></label></div></div><div class="_pc_PointToComment_div_d12efed5_0"><div class="_pc_InlineNote_div_de01b651_0 _pc_inst_b2e0c9b9_0" aria-label="Feedback note" role="group"><textarea class="_pc_InlineNote_textarea_bc6ea59a_0" aria-label="What should change?" placeholder="Add a comment\u2026" rows="3"> </textarea></div></div><div class="_pc_PointToComment_div_2b9addac_0"><button class="_pc_Pin_button_e73d2819_0 _pc_inst_1ecd82a2_0" aria-label="Note 1" type="button"><span class="_pc_Pin_span_d90adc3a_0">1</span></button></div><div class="_pc_PointToComment_div_aaf830f2_0"><button class="_pc_FinishButton_button_f5b35cdb_0 _pc_inst_fa52cd3d_0" type="button">Finish</button></div></div>', false);
var _t_Step2_PointAndDoodle = tpl('<div class="_pc_Step2_PointAndDoodle_div_a1997833_0"><div class="_pc_ResearchPage_div_fe4ec08c_0 _pc_inst_ea300544_0 v-capture"><header class="_pc_ResearchPage_header_c05acfa4_0"><div class="_pc_ResearchPage_div_12d3206b_0"><svg class="_pc_OmonoMark_svg_4d441e85_0 _pc_inst_c6859d21_0" aria-hidden="true" fill="none" stroke="currentColor" viewBox="0 0 28 28"><circle class="_pc_OmonoMark_circle_0e73ecbd_0" cx="14" cy="14" r="12.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_04eff5d3_0" cx="14" cy="14" r="8.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_21462c16_0" cx="14" cy="14" r="4.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_459a18f9_0" cx="14" cy="14" fill="currentColor" r="1.5" stroke="none"></circle></svg><span class="_pc_ResearchPage_span_4d6a47d4_0">Omono</span></div><button class="_pc_ResearchPage_button_56ef2276_0" aria-label="Open library" type="button"><svg class="_pc_LibraryIcon_svg_6fcf93f0_0 _pc_inst_89ac1779_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.4" viewBox="0 0 24 24"><path class="_pc_LibraryIcon_path_563b940a_0" d="M4 4v16M8 8v12M12 6v14M16 6l4 14"></path></svg></button></header><p class="_pc_ResearchPage_p_98fcd3b5_0">FIELD NOTES   /   04</p><h1 class="_pc_ResearchPage_h1_410b814d_0">Transit Corridor</h1><div class="_pc_ResearchPage_div_f711cdcc_0" aria-hidden="true"></div><div class="_pc_ResearchPage_div_b573c056_0"><button class="_pc_ResearchPage_button_f413ec07_0" type="button"><svg class="_pc_PanesIcon_svg_e17cb3f8_0 _pc_inst_7b4eb771_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.2" viewBox="0 0 16 16"><path class="_pc_PanesIcon_path_d72123ad_0" d="M2 3h12v10H2zM8 3v10"></path></svg><span class="_pc_ResearchPage_span_89ee12c9_0">Compare</span></button></div><div class="_pc_ResearchPage_div_c6cc0fc9_0"><div class="_pc_ResearchPage_div_ebf47a6e_0"><div class="_pc_CorridorMap_div_55082f3b_0 _pc_inst_82e42069_0" aria-label="Map of the proposed Nicollet transit alignment crossing the Mississippi" role="img"></div></div><div class="_pc_ResearchPage_div_7ce33345_0"></div></div><div class="_pc_ResearchPage_div_2c99eaf7_0"><p class="_pc_ResearchPage_p_39413756_0">Fig. 01    Proposed alignment</p><span class="_pc_ResearchPage_span_570350fc_0">1 source</span></div><article class="_pc_ResearchPage_article_7895ca6d_0"><h2 class="_pc_ResearchPage_h2_78774513_0">A new route through Nicollet</h2><p class="_pc_ResearchPage_p_6b13971d_0">The Metro Council approved a route along Nicollet Avenue, placing seven stations within a short walk of the south side.</p><p class="_pc_ResearchPage_p_81678c3c_0">City Clerk filing 8841 \xB7 12 Nov 2026</p></article></div><div class="_pc_Step2_PointAndDoodle_div_7420dd47_0" aria-hidden="true"></div><div class="_pc_Step2_PointAndDoodle_div_9f4c507e_0"><div class="_pc_InlineNote_div_de01b651_0 _pc_inst_267424b3_0" aria-label="Feedback note" role="group"><textarea class="_pc_InlineNote_textarea_bc6ea59a_0" aria-label="What should change?" placeholder="Add a comment\u2026" rows="3">Compare opens a blank pane with one source. Could we disable it until I add another?</textarea></div></div><div class="_pc_Step2_PointAndDoodle_div_d0ca1a81_0"><button class="_pc_Pin_button_e73d2819_0 _pc_inst_031a4ed8_0" aria-label="Note 1" type="button"><span class="_pc_Pin_span_d90adc3a_0">1</span></button></div><div class="_pc_Step2_PointAndDoodle_div_0b440aa5_0"><button class="_pc_FinishButton_button_f5b35cdb_0 _pc_inst_6e934fd6_0" type="button">Finish</button></div></div>', false);
var _t_Walkthrough = tpl('<div class="_pc_Walkthrough_div_eb33bd70_0"><div class="_pc_ResearchPage_div_fe4ec08c_0 _pc_inst_a8a6ec90_0 v-capture"><header class="_pc_ResearchPage_header_c05acfa4_0"><div class="_pc_ResearchPage_div_12d3206b_0"><svg class="_pc_OmonoMark_svg_4d441e85_0 _pc_inst_c6859d21_0" aria-hidden="true" fill="none" stroke="currentColor" viewBox="0 0 28 28"><circle class="_pc_OmonoMark_circle_0e73ecbd_0" cx="14" cy="14" r="12.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_04eff5d3_0" cx="14" cy="14" r="8.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_21462c16_0" cx="14" cy="14" r="4.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_459a18f9_0" cx="14" cy="14" fill="currentColor" r="1.5" stroke="none"></circle></svg><span class="_pc_ResearchPage_span_4d6a47d4_0">Omono</span></div><button class="_pc_ResearchPage_button_56ef2276_0" aria-label="Open library" type="button"><svg class="_pc_LibraryIcon_svg_6fcf93f0_0 _pc_inst_89ac1779_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.4" viewBox="0 0 24 24"><path class="_pc_LibraryIcon_path_563b940a_0" d="M4 4v16M8 8v12M12 6v14M16 6l4 14"></path></svg></button></header><p class="_pc_ResearchPage_p_98fcd3b5_0">FIELD NOTES   /   04</p><h1 class="_pc_ResearchPage_h1_410b814d_0">Transit Corridor</h1><div class="_pc_ResearchPage_div_f711cdcc_0" aria-hidden="true"></div><div class="_pc_ResearchPage_div_b573c056_0"><button class="_pc_ResearchPage_button_f413ec07_0" type="button"><svg class="_pc_PanesIcon_svg_e17cb3f8_0 _pc_inst_7b4eb771_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.2" viewBox="0 0 16 16"><path class="_pc_PanesIcon_path_d72123ad_0" d="M2 3h12v10H2zM8 3v10"></path></svg><span class="_pc_ResearchPage_span_89ee12c9_0">Compare</span></button></div><div class="_pc_ResearchPage_div_c6cc0fc9_0"><div class="_pc_ResearchPage_div_ebf47a6e_0"><div class="_pc_CorridorMap_div_55082f3b_0 _pc_inst_82e42069_0" aria-label="Map of the proposed Nicollet transit alignment crossing the Mississippi" role="img"></div></div><div class="_pc_ResearchPage_div_7ce33345_0"></div></div><div class="_pc_ResearchPage_div_2c99eaf7_0"><p class="_pc_ResearchPage_p_39413756_0">Fig. 01    Proposed alignment</p><span class="_pc_ResearchPage_span_570350fc_0">1 source</span></div><article class="_pc_ResearchPage_article_7895ca6d_0"><h2 class="_pc_ResearchPage_h2_78774513_0">A new route through Nicollet</h2><p class="_pc_ResearchPage_p_6b13971d_0">The Metro Council approved a route along Nicollet Avenue, placing seven stations within a short walk of the south side.</p><p class="_pc_ResearchPage_p_81678c3c_0">City Clerk filing 8841 \xB7 12 Nov 2026</p></article></div><div class="_pc_Walkthrough_div_04800dc4_0"><div class="_pc_EditablePin_div_78fe6285_0 _pc_inst_0d760fd5_0 v-end"><span class="_pc_EditablePin_span_52be1128_0" aria-hidden="true">1</span><input class="_pc_EditablePin_input_2b7c5d29_0" aria-label="Select pin 1" name="edit-pin" type="radio"><div class="_pc_EditablePin_div_5b77af6a_0"><input class="_pc_EditablePin_input_cd2684bd_0" aria-label="Edit comment" type="text" value="Compare opens blank"><label class="_pc_EditablePin_label_c5b0e3be_0"><input class="_pc_EditablePin_input_d71d54dd_0" aria-label="Remove pin 1" name="remove-pin" type="checkbox"><span class="_pc_EditablePin_span_c5d0790d_0" aria-hidden="true">\xD7</span><span class="_pc_EditablePin_span_06f80834_0">Remove pin</span></label></div></div></div><div class="_pc_Walkthrough_div_0780127d_0"><div class="_pc_EditablePin_div_78fe6285_0 _pc_inst_e517bf5a_0 v-center"><span class="_pc_EditablePin_span_52be1128_0" aria-hidden="true">2</span><input class="_pc_EditablePin_input_2b7c5d29_0" aria-label="Select pin 2" checked name="edit-pin" type="radio"><div class="_pc_EditablePin_div_5b77af6a_0"><input class="_pc_EditablePin_input_cd2684bd_0" aria-label="Edit comment" type="text" value="Map crops the last stop"><label class="_pc_EditablePin_label_c5b0e3be_0"><input class="_pc_EditablePin_input_d71d54dd_0" aria-label="Remove pin 2" name="remove-pin" type="checkbox"><span class="_pc_EditablePin_span_c5d0790d_0" aria-hidden="true">\xD7</span><span class="_pc_EditablePin_span_06f80834_0">Remove pin</span></label></div></div></div><div class="_pc_Walkthrough_div_068010ea_0"><div class="_pc_EditablePin_div_78fe6285_0 _pc_inst_7c8c29e5_0 v-start"><span class="_pc_EditablePin_span_52be1128_0" aria-hidden="true">3</span><input class="_pc_EditablePin_input_2b7c5d29_0" aria-label="Select pin 3" name="edit-pin" type="radio"><div class="_pc_EditablePin_div_5b77af6a_0"><input class="_pc_EditablePin_input_cd2684bd_0" aria-label="Edit comment" type="text" value="Missing source link"><label class="_pc_EditablePin_label_c5b0e3be_0"><input class="_pc_EditablePin_input_d71d54dd_0" aria-label="Remove pin 3" name="remove-pin" type="checkbox"><span class="_pc_EditablePin_span_c5d0790d_0" aria-hidden="true">\xD7</span><span class="_pc_EditablePin_span_06f80834_0">Remove pin</span></label></div></div></div><div class="_pc_Walkthrough_div_d2a9a031_0"><button class="_pc_FinishButton_button_f5b35cdb_0 _pc_inst_2d7e5810_0" type="button">Finish</button></div></div>', false);
var _t_LocalEditSent = tpl('<div class="_pc_LocalEditSent_div_bc689a93_0"><div class="_pc_ResearchPage_div_fe4ec08c_0 _pc_inst_4a7118ea_0 v-idle"><header class="_pc_ResearchPage_header_c05acfa4_0"><div class="_pc_ResearchPage_div_12d3206b_0"><svg class="_pc_OmonoMark_svg_4d441e85_0 _pc_inst_c6859d21_0" aria-hidden="true" fill="none" stroke="currentColor" viewBox="0 0 28 28"><circle class="_pc_OmonoMark_circle_0e73ecbd_0" cx="14" cy="14" r="12.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_04eff5d3_0" cx="14" cy="14" r="8.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_21462c16_0" cx="14" cy="14" r="4.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_459a18f9_0" cx="14" cy="14" fill="currentColor" r="1.5" stroke="none"></circle></svg><span class="_pc_ResearchPage_span_4d6a47d4_0">Omono</span></div><button class="_pc_ResearchPage_button_56ef2276_0" aria-label="Open library" type="button"><svg class="_pc_LibraryIcon_svg_6fcf93f0_0 _pc_inst_89ac1779_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.4" viewBox="0 0 24 24"><path class="_pc_LibraryIcon_path_563b940a_0" d="M4 4v16M8 8v12M12 6v14M16 6l4 14"></path></svg></button></header><p class="_pc_ResearchPage_p_98fcd3b5_0">FIELD NOTES   /   04</p><h1 class="_pc_ResearchPage_h1_410b814d_0">Transit Corridor</h1><div class="_pc_ResearchPage_div_f711cdcc_0" aria-hidden="true"></div><div class="_pc_ResearchPage_div_b573c056_0"><button class="_pc_ResearchPage_button_f413ec07_0" type="button"><svg class="_pc_PanesIcon_svg_e17cb3f8_0 _pc_inst_7b4eb771_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.2" viewBox="0 0 16 16"><path class="_pc_PanesIcon_path_d72123ad_0" d="M2 3h12v10H2zM8 3v10"></path></svg><span class="_pc_ResearchPage_span_89ee12c9_0">Compare</span></button></div><div class="_pc_ResearchPage_div_c6cc0fc9_0"><div class="_pc_ResearchPage_div_ebf47a6e_0"><div class="_pc_CorridorMap_div_55082f3b_0 _pc_inst_82e42069_0" aria-label="Map of the proposed Nicollet transit alignment crossing the Mississippi" role="img"></div></div><div class="_pc_ResearchPage_div_7ce33345_0"></div></div><div class="_pc_ResearchPage_div_2c99eaf7_0"><p class="_pc_ResearchPage_p_39413756_0">Fig. 01    Proposed alignment</p><span class="_pc_ResearchPage_span_570350fc_0">1 source</span></div><article class="_pc_ResearchPage_article_7895ca6d_0"><h2 class="_pc_ResearchPage_h2_78774513_0">A new route through Nicollet</h2><p class="_pc_ResearchPage_p_6b13971d_0">The Metro Council approved a route along Nicollet Avenue, placing seven stations within a short walk of the south side.</p><p class="_pc_ResearchPage_p_81678c3c_0">City Clerk filing 8841 \xB7 12 Nov 2026</p></article></div><div class="_pc_LocalEditSent_div_63fa8dd9_0"><div class="_pc_PointCue_div_f4a3fb0c_0 _pc_inst_9bfe64de_0 v-confirmation" role="status"><svg class="_pc_PointCue_svg_7dde3a9e_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.4" viewBox="0 0 16 16"><path class="_pc_PointCue_path_e338d847_0" d="M3 2.5 13 6.8 8.8 8.6 7 12.8Z"></path></svg><span class="_pc_PointCue_span_3e4eefc1_0">Edit sent</span><label class="_pc_PointCue_label_11d2f1ad_0"><input class="_pc_PointCue_input_bc99d06f_0" aria-label="Exit feedback mode" name="exit-mode" type="checkbox"><span class="_pc_PointCue_span_7287ec20_0" aria-hidden="true">\xD7</span></label></div></div></div>', false);
var _t_ThankYou = tpl('<div class="_pc_ThankYou_div_018ca663_0"><div class="_pc_Workspace_div_8b3c8021_0 _pc_inst_af59be71_0"><div class="_pc_Workspace_div_3ac3f188_0"><div class="_pc_Workspace_div_7e300ba4_0" aria-hidden="true"></div><div class="_pc_Workspace_div_1126ea08_0" aria-hidden="true"></div><div class="_pc_Workspace_div_9602de6c_0" aria-hidden="true"></div><div class="_pc_Workspace_div_067f9c15_0" aria-hidden="true"></div><div class="_pc_AgentNode_div_69ea7fe5_0 _pc_inst_93f2f1ea_0 v-cool" style="--pc-xPct: 20; --pc-yPx: 255"><div class="_pc_AgentNode_div_8f50b86b_0" aria-hidden="true"><span class="_pc_AgentNode_span_80480e21_0"></span><span class="_pc_AgentNode_span_ea3bf385_0"></span><div class="_pc_AgentNode_div_61739d5f_0"><div class="_pc_AgentNode_div_d1272e33_0"><span class="_pc_AgentNode_span_8084a226_0"></span></div></div></div><div class="_pc_AgentNode_div_3c12b5f9_0"><span class="_pc_AgentNode_span_c71b0aad_0">Atlas</span><span class="_pc_AgentNode_span_12f3ac29_0">Claude \xB7 Sonnet</span></div></div><div class="_pc_AgentNode_div_69ea7fe5_0 _pc_inst_ffe25e11_0 v-warm v-fromTop" style="--pc-xPct: 45; --pc-yPx: 446"><div class="_pc_AgentNode_div_8f50b86b_0" aria-hidden="true"><span class="_pc_AgentNode_span_80480e21_0"></span><span class="_pc_AgentNode_span_ea3bf385_0"></span><div class="_pc_AgentNode_div_61739d5f_0"><div class="_pc_AgentNode_div_d1272e33_0"><span class="_pc_AgentNode_span_8084a226_0"></span></div></div></div><div class="_pc_AgentNode_div_3c12b5f9_0"><span class="_pc_AgentNode_span_c71b0aad_0">Visual QA</span><span class="_pc_AgentNode_span_12f3ac29_0">Codex</span></div></div><div class="_pc_AgentNode_div_69ea7fe5_0 _pc_inst_3e585278_0 v-neutral v-fromTop v-fromLeft" style="--pc-xPct: 78; --pc-yPx: 220"><div class="_pc_AgentNode_div_8f50b86b_0" aria-hidden="true"><span class="_pc_AgentNode_span_80480e21_0"></span><span class="_pc_AgentNode_span_ea3bf385_0"></span><div class="_pc_AgentNode_div_61739d5f_0"><div class="_pc_AgentNode_div_d1272e33_0"><span class="_pc_AgentNode_span_8084a226_0"></span></div></div></div><div class="_pc_AgentNode_div_3c12b5f9_0"><span class="_pc_AgentNode_span_c71b0aad_0">Reviewer</span><span class="_pc_AgentNode_span_12f3ac29_0">Claude \xB7 Opus</span></div></div></div><header class="_pc_Workspace_header_aeba0d17_0"><div class="_pc_Workspace_div_7511d743_0"><span class="_pc_OrbitMark_span_66abeb76_0 _pc_inst_46a07810_0" aria-hidden="true"><span class="_pc_OrbitMark_span_1db62067_0"></span><span class="_pc_OrbitMark_span_4b511a96_0"></span></span><span class="_pc_Workspace_span_a9d4aab7_0">Mothership</span><span class="_pc_Workspace_span_221e5031_0" aria-hidden="true"></span><span class="_pc_Workspace_span_1f54d4bd_0">Transit Lab</span></div><div class="_pc_Workspace_div_b42f80c1_0"><span class="_pc_Workspace_span_03102283_0" aria-hidden="true"></span><span class="_pc_Workspace_span_407592b7_0">Local Hub</span></div></header><div class="_pc_Workspace_div_7517a887_0"><div class="_pc_Workspace_div_e5172e11_0" aria-label="Canvas zoom" role="group"><button class="_pc_Workspace_button_536ef307_0" aria-label="Zoom out" type="button">\u2212</button><span class="_pc_Workspace_span_e780a815_0">100%</span><button class="_pc_Workspace_button_7d036d26_0" aria-label="Zoom in" type="button">+</button></div><span class="_pc_Workspace_span_982291b7_0">3 agents</span></div></div><div class="_pc_ThankYou_div_d74eed28_0"><div class="_pc_PointCue_div_f4a3fb0c_0 _pc_inst_f26209c3_0 v-confirmation" role="status"><svg class="_pc_PointCue_svg_7dde3a9e_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.4" viewBox="0 0 16 16"><path class="_pc_PointCue_path_e338d847_0" d="M3 2.5 13 6.8 8.8 8.6 7 12.8Z"></path></svg><span class="_pc_PointCue_span_3e4eefc1_0">Thanks for the feedback! We\u2019ll get to this shortly.</span><label class="_pc_PointCue_label_11d2f1ad_0"><input class="_pc_PointCue_input_bc99d06f_0" aria-label="Exit feedback mode" name="exit-mode" type="checkbox"><span class="_pc_PointCue_span_7287ec20_0" aria-hidden="true">\xD7</span></label></div></div></div>', false);
var _t_SendFeedback = tpl('<div class="_pc_SendFeedback_div_27f80551_0"><div class="_pc_SendFeedback_div_d981bc97_0"><div class="_pc_ResearchPage_div_fe4ec08c_0 _pc_inst_af32f3ac_0 v-capture"><header class="_pc_ResearchPage_header_c05acfa4_0"><div class="_pc_ResearchPage_div_12d3206b_0"><svg class="_pc_OmonoMark_svg_4d441e85_0 _pc_inst_c6859d21_0" aria-hidden="true" fill="none" stroke="currentColor" viewBox="0 0 28 28"><circle class="_pc_OmonoMark_circle_0e73ecbd_0" cx="14" cy="14" r="12.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_04eff5d3_0" cx="14" cy="14" r="8.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_21462c16_0" cx="14" cy="14" r="4.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_459a18f9_0" cx="14" cy="14" fill="currentColor" r="1.5" stroke="none"></circle></svg><span class="_pc_ResearchPage_span_4d6a47d4_0">Omono</span></div><button class="_pc_ResearchPage_button_56ef2276_0" aria-label="Open library" type="button"><svg class="_pc_LibraryIcon_svg_6fcf93f0_0 _pc_inst_89ac1779_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.4" viewBox="0 0 24 24"><path class="_pc_LibraryIcon_path_563b940a_0" d="M4 4v16M8 8v12M12 6v14M16 6l4 14"></path></svg></button></header><p class="_pc_ResearchPage_p_98fcd3b5_0">FIELD NOTES   /   04</p><h1 class="_pc_ResearchPage_h1_410b814d_0">Transit Corridor</h1><div class="_pc_ResearchPage_div_f711cdcc_0" aria-hidden="true"></div><div class="_pc_ResearchPage_div_b573c056_0"><button class="_pc_ResearchPage_button_f413ec07_0" type="button"><svg class="_pc_PanesIcon_svg_e17cb3f8_0 _pc_inst_7b4eb771_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.2" viewBox="0 0 16 16"><path class="_pc_PanesIcon_path_d72123ad_0" d="M2 3h12v10H2zM8 3v10"></path></svg><span class="_pc_ResearchPage_span_89ee12c9_0">Compare</span></button></div><div class="_pc_ResearchPage_div_c6cc0fc9_0"><div class="_pc_ResearchPage_div_ebf47a6e_0"><div class="_pc_CorridorMap_div_55082f3b_0 _pc_inst_82e42069_0" aria-label="Map of the proposed Nicollet transit alignment crossing the Mississippi" role="img"></div></div><div class="_pc_ResearchPage_div_7ce33345_0"></div></div><div class="_pc_ResearchPage_div_2c99eaf7_0"><p class="_pc_ResearchPage_p_39413756_0">Fig. 01    Proposed alignment</p><span class="_pc_ResearchPage_span_570350fc_0">1 source</span></div><article class="_pc_ResearchPage_article_7895ca6d_0"><h2 class="_pc_ResearchPage_h2_78774513_0">A new route through Nicollet</h2><p class="_pc_ResearchPage_p_6b13971d_0">The Metro Council approved a route along Nicollet Avenue, placing seven stations within a short walk of the south side.</p><p class="_pc_ResearchPage_p_81678c3c_0">City Clerk filing 8841 \xB7 12 Nov 2026</p></article></div></div><div class="_pc_SendFeedback_div_da9f2191_0"><div class="_pc_ResearchPage_div_fe4ec08c_0 _pc_inst_e3b827f2_0 v-idle"><header class="_pc_ResearchPage_header_c05acfa4_0"><div class="_pc_ResearchPage_div_12d3206b_0"><svg class="_pc_OmonoMark_svg_4d441e85_0 _pc_inst_c6859d21_0" aria-hidden="true" fill="none" stroke="currentColor" viewBox="0 0 28 28"><circle class="_pc_OmonoMark_circle_0e73ecbd_0" cx="14" cy="14" r="12.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_04eff5d3_0" cx="14" cy="14" r="8.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_21462c16_0" cx="14" cy="14" r="4.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_459a18f9_0" cx="14" cy="14" fill="currentColor" r="1.5" stroke="none"></circle></svg><span class="_pc_ResearchPage_span_4d6a47d4_0">Omono</span></div><button class="_pc_ResearchPage_button_56ef2276_0" aria-label="Open library" type="button"><svg class="_pc_LibraryIcon_svg_6fcf93f0_0 _pc_inst_89ac1779_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.4" viewBox="0 0 24 24"><path class="_pc_LibraryIcon_path_563b940a_0" d="M4 4v16M8 8v12M12 6v14M16 6l4 14"></path></svg></button></header><p class="_pc_ResearchPage_p_98fcd3b5_0">FIELD NOTES   /   04</p><h1 class="_pc_ResearchPage_h1_410b814d_0">Transit Corridor</h1><div class="_pc_ResearchPage_div_f711cdcc_0" aria-hidden="true"></div><div class="_pc_ResearchPage_div_b573c056_0"><button class="_pc_ResearchPage_button_f413ec07_0" type="button"><svg class="_pc_PanesIcon_svg_e17cb3f8_0 _pc_inst_7b4eb771_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.2" viewBox="0 0 16 16"><path class="_pc_PanesIcon_path_d72123ad_0" d="M2 3h12v10H2zM8 3v10"></path></svg><span class="_pc_ResearchPage_span_89ee12c9_0">Compare</span></button></div><div class="_pc_ResearchPage_div_c6cc0fc9_0"><div class="_pc_ResearchPage_div_ebf47a6e_0"><div class="_pc_CorridorMap_div_55082f3b_0 _pc_inst_82e42069_0" aria-label="Map of the proposed Nicollet transit alignment crossing the Mississippi" role="img"></div></div><div class="_pc_ResearchPage_div_7ce33345_0"></div></div><div class="_pc_ResearchPage_div_2c99eaf7_0"><p class="_pc_ResearchPage_p_39413756_0">Fig. 01    Proposed alignment</p><span class="_pc_ResearchPage_span_570350fc_0">1 source</span></div><article class="_pc_ResearchPage_article_7895ca6d_0"><h2 class="_pc_ResearchPage_h2_78774513_0">A new route through Nicollet</h2><p class="_pc_ResearchPage_p_6b13971d_0">The Metro Council approved a route along Nicollet Avenue, placing seven stations within a short walk of the south side.</p><p class="_pc_ResearchPage_p_81678c3c_0">City Clerk filing 8841 \xB7 12 Nov 2026</p></article></div></div><div class="_pc_SendFeedback_div_403eb955_0"><div class="_pc_SendFeedback_div_f4c8e421_0"><div class="_pc_FeedbackComposer_div_ab1fdb75_0 _pc_inst_6fb9bde5_0" aria-label="Feedback" role="group"><h2 class="_pc_FeedbackComposer_h2_a580ef21_0">Feedback</h2><textarea class="_pc_FeedbackComposer_textarea_6a8c7b2f_0" aria-label="Comment" placeholder="Add a comment\u2026" rows="3">Compare opens a blank pane when I have just one source.</textarea><div class="_pc_FeedbackComposer_div_f7f872c7_0"><div class="_pc_FeedbackComposer_div_acbd37b1_0" aria-label="Spot 1: Compare button" role="img"><div class="_pc_FeedbackComposer_div_205037ba_0"><svg class="_pc_FeedbackComposer_svg_f706edd4_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.2" viewBox="0 0 16 16"><path class="_pc_FeedbackComposer_path_a8540c2e_0" d="M2 3h12v10H2zM8 3v10"></path></svg><span class="_pc_FeedbackComposer_span_4fc99826_0">Compare</span></div><span class="_pc_FeedbackComposer_span_4c126820_0">1</span></div><div class="_pc_FeedbackComposer_div_4e381a64_0" aria-label="Spot 2: Corridor map around the Nicollet stop" role="img"><div class="_pc_CorridorMap_div_55082f3b_0 _pc_inst_eaf1abb7_0 v-thumbnail" aria-label="Map of the proposed Nicollet transit alignment crossing the Mississippi" role="img"></div><span class="_pc_FeedbackComposer_span_753551b0_0">2</span></div><div class="_pc_FeedbackComposer_div_a4e5fde4_0" aria-label="Spot 3: Figure caption, Fig. 01, 1 source" role="img"><div class="_pc_FeedbackComposer_div_f9d3dda4_0"><span class="_pc_FeedbackComposer_span_db458577_0">Fig. 01</span><span class="_pc_FeedbackComposer_span_862b99ee_0">1 source</span></div><span class="_pc_FeedbackComposer_span_06a9fc08_0">3</span></div></div><p class="_pc_FeedbackComposer_p_12d3fdc3_0" role="alert"> </p><div class="_pc_FeedbackComposer_div_be870d19_0"><label class="_pc_FeedbackComposer_label_2ef25c67_0"><input class="_pc_FeedbackComposer_input_93fe86d3_0" aria-label="Cancel" name="cancel-feedback" type="checkbox"><span class="_pc_FeedbackComposer_span_19426722_0" aria-hidden="true">Cancel</span></label><label class="_pc_FeedbackComposer_label_ee7d7c6b_0"><input class="_pc_FeedbackComposer_input_bc021404_0" aria-label="Send" name="send-feedback" type="checkbox"><span class="_pc_FeedbackComposer_span_1a2bf2ed_0" aria-hidden="true">Send</span></label></div></div></div></div><div class="_pc_SendFeedback_div_2f4ee4a0_0"><div class="_pc_PointCue_div_f4a3fb0c_0 _pc_inst_d8efd97d_0 v-confirmation" role="status"><svg class="_pc_PointCue_svg_7dde3a9e_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.4" viewBox="0 0 16 16"><path class="_pc_PointCue_path_e338d847_0" d="M3 2.5 13 6.8 8.8 8.6 7 12.8Z"></path></svg><span class="_pc_PointCue_span_3e4eefc1_0">Thanks for the feedback! We\u2019ll get to this shortly.</span><label class="_pc_PointCue_label_11d2f1ad_0"><input class="_pc_PointCue_input_bc99d06f_0" aria-label="Exit feedback mode" name="exit-mode" type="checkbox"><span class="_pc_PointCue_span_7287ec20_0" aria-hidden="true">\xD7</span></label></div></div></div>', false);
var _sg_SendFeedback = Object.freeze({ "spotItems": 8 });
var _H_SendFeedback = class {
  slotGaps = _sg_SendFeedback;
  constructor(initial, existingRoot, opts) {
    const root = existingRoot ?? _t_SendFeedback();
    this.root = root;
    const _n0 = root.firstChild;
    const _n1 = _n0.firstChild;
    const _n2 = _n1.firstChild;
    const _n3 = _n2.firstChild;
    const _n4 = _n3.firstChild;
    const _n5 = _n4.firstChild;
    const _n6 = _n5.nextSibling;
    const _n7 = _n6.nextSibling;
    const _n8 = _n7.nextSibling;
    const _n9 = _n4.nextSibling;
    const _n10 = _n3.nextSibling;
    const _n11 = _n10.firstChild;
    const _n12 = _n11.firstChild;
    const _n13 = _n2.nextSibling;
    const _n14 = _n13.nextSibling;
    const _n15 = _n14.nextSibling;
    const _n16 = _n15.nextSibling;
    const _n17 = _n16.firstChild;
    const _n18 = _n17.firstChild;
    const _n19 = _n18.firstChild;
    const _n20 = _n18.nextSibling;
    const _n21 = _n16.nextSibling;
    const _n22 = _n21.firstChild;
    const _n23 = _n22.firstChild;
    const _n24 = _n22.nextSibling;
    const _n25 = _n21.nextSibling;
    const _n26 = _n25.firstChild;
    const _n27 = _n26.nextSibling;
    const _n28 = _n25.nextSibling;
    const _n29 = _n28.firstChild;
    const _n30 = _n29.nextSibling;
    const _n31 = _n30.nextSibling;
    const _n32 = _n0.nextSibling;
    const _n33 = _n32.firstChild;
    const _n34 = _n33.firstChild;
    const _n35 = _n34.firstChild;
    const _n36 = _n35.firstChild;
    const _n37 = _n36.firstChild;
    const _n38 = _n37.nextSibling;
    const _n39 = _n38.nextSibling;
    const _n40 = _n39.nextSibling;
    const _n41 = _n36.nextSibling;
    const _n42 = _n35.nextSibling;
    const _n43 = _n42.firstChild;
    const _n44 = _n43.firstChild;
    const _n45 = _n34.nextSibling;
    const _n46 = _n45.nextSibling;
    const _n47 = _n46.nextSibling;
    const _n48 = _n47.nextSibling;
    const _n49 = _n48.firstChild;
    const _n50 = _n49.firstChild;
    const _n51 = _n50.firstChild;
    const _n52 = _n50.nextSibling;
    const _n53 = _n48.nextSibling;
    const _n54 = _n53.firstChild;
    const _n55 = _n54.firstChild;
    const _n56 = _n54.nextSibling;
    const _n57 = _n53.nextSibling;
    const _n58 = _n57.firstChild;
    const _n59 = _n58.nextSibling;
    const _n60 = _n57.nextSibling;
    const _n61 = _n60.firstChild;
    const _n62 = _n61.nextSibling;
    const _n63 = _n62.nextSibling;
    const _n64 = _n32.nextSibling;
    const _n65 = _n64.firstChild;
    const _n66 = _n65.firstChild;
    const _n67 = _n66.firstChild;
    const _n68 = _n67.nextSibling;
    const _n69 = _n68.firstChild;
    const _n70 = _n68.nextSibling;
    const _n71 = _n70.firstChild;
    const _n72 = _n71.firstChild;
    const _n73 = _n72.firstChild;
    const _n74 = _n73.firstChild;
    const _n75 = _n73.nextSibling;
    const _n76 = _n72.nextSibling;
    const _n77 = _n71.nextSibling;
    const _n78 = _n77.firstChild;
    const _n79 = _n78.nextSibling;
    const _n80 = _n77.nextSibling;
    const _n81 = _n80.firstChild;
    const _n82 = _n81.firstChild;
    const _n83 = _n82.nextSibling;
    const _n84 = _n81.nextSibling;
    const _n85 = _n70.nextSibling;
    const _n86 = _n85.firstChild;
    const _n87 = _n85.nextSibling;
    const _n88 = _n87.firstChild;
    const _n89 = _n88.firstChild;
    const _n90 = _n89.nextSibling;
    const _n91 = _n88.nextSibling;
    const _n92 = _n91.firstChild;
    const _n93 = _n92.nextSibling;
    const _n94 = _n93.firstChild;
    const _n95 = _n64.nextSibling;
    const _n96 = _n95.firstChild;
    const _n97 = _n96.firstChild;
    const _n98 = _n97.firstChild;
    const _n99 = _n97.nextSibling;
    const _n100 = _n99.firstChild;
    const _n101 = _n99.nextSibling;
    const _n102 = _n101.firstChild;
    const _n103 = _n102.nextSibling;
    this._t0 = _n69;
    this._dt0 = "Compare opens a blank pane when I have just one source.";
    this._t1 = _n86;
    this._dt1 = "";
    _n86.data = "";
    this._t2 = _n94;
    this._dt2 = "Send";
    this._t3 = _n100;
    this._dt3 = "Thanks for the feedback! We\u2019ll get to this shortly.";
    this._a0 = _n92;
    this._da0 = "Send";
    this.slots = _EMPTY;
    this.nodes = {
      "screen": root,
      "captureHost": _n0,
      "page": _n1,
      "nav": _n2,
      "brand": _n3,
      "root": _n4,
      "outer": _n5,
      "middle": _n6,
      "inner": _n7,
      "core": _n8,
      "wordmark": _n9,
      "libraryBtn": _n10,
      "books": _n12,
      "eyebrow": _n13,
      "title": _n14,
      "titleRedaction": _n15,
      "compare": _n16,
      "compareReady": _n17,
      "panes": _n19,
      "readyLabel": _n20,
      "artwork": _n21,
      "mapPane": _n22,
      "plate": _n23,
      "emptyPane": _n24,
      "caption": _n25,
      "figure": _n26,
      "sourceCount": _n27,
      "story": _n28,
      "headline": _n29,
      "body": _n30,
      "credit": _n31,
      "idleHost": _n32,
      "scrim": _n64,
      "sheetSpot": _n65,
      "sheet": _n66,
      "heading": _n67,
      "field": _n68,
      "spots": _n70,
      "compareSpot": _n71,
      "compareCrop": _n72,
      "panesIcon": _n73,
      "compareText": _n75,
      "comparePin": _n76,
      "mapSpot": _n77,
      "mapPin": _n79,
      "captionSpot": _n80,
      "captionCrop": _n81,
      "figureText": _n82,
      "sourceText": _n83,
      "captionPin": _n84,
      "errorNote": _n85,
      "footer": _n87,
      "cancel": _n88,
      "cancelInput": _n89,
      "cancelText": _n90,
      "send": _n91,
      "sendInput": _n92,
      "sendText": _n93,
      "confirmationSpot": _n95,
      "cue": _n102,
      "cursorIcon": _n97,
      "arrow": _n98,
      "cueText": _n99,
      "exit": _n101,
      "exitInput": _n102,
      "exitMark": _n103
    };
    this._vb0 = false;
    this._vb1 = false;
    this._sc = "";
    this.hasExitAnimation = false;
    if (initial) this.update(initial);
  }
  _cls() {
    let c = "_pc_SendFeedback_div_27f80551_0";
    if (this._vb0) c += " v-sent";
    if (this._vb1) c += " v-dismissed";
    if (this._sc) c += " " + this._sc;
    this.root.className = c;
  }
  setVar(cssVar, value) {
    if (value === void 0) this.root.style.removeProperty(cssVar);
    else this.root.style.setProperty(cssVar, String(value));
  }
  set_comment(v) {
    const _s0 = v == null ? "Compare opens a blank pane when I have just one source." : String(v);
    if (_s0 !== this._dt0) {
      this._dt0 = _s0;
      this._t0.data = _s0;
    }
  }
  set_dismissed(v) {
    const _b = Boolean(v);
    if (_b !== this._vb1) {
      this._vb1 = _b;
      this._cls();
    }
  }
  set_errorMessage(v) {
    const _s1 = v == null ? "" : String(v);
    if (_s1 !== this._dt1) {
      this._dt1 = _s1;
      this._t1.data = _s1;
    }
  }
  set_message(v) {
    const _s3 = v == null ? "Thanks for the feedback! We\u2019ll get to this shortly." : String(v);
    if (_s3 !== this._dt3) {
      this._dt3 = _s3;
      this._t3.data = _s3;
    }
  }
  set_sent(v) {
    const _b = Boolean(v);
    if (_b !== this._vb0) {
      this._vb0 = _b;
      this._cls();
    }
  }
  set_submitLabel(v) {
    const _s2 = v == null ? "Send" : String(v);
    if (_s2 !== this._dt2) {
      this._dt2 = _s2;
      this._t2.data = _s2;
    }
    const _sa0 = v == null ? null : String(v);
    if (_sa0 !== this._da0) {
      this._da0 = _sa0;
      if (_sa0 === null) this._a0.removeAttribute("aria-label");
      else this._a0.setAttribute("aria-label", _sa0);
    }
  }
  update(next2) {
    if (!next2) return;
    let _cd = false;
    const _sc = next2.$$scopeClassName;
    if (_sc !== void 0 && _sc !== this._sc) {
      this._sc = _sc || "";
      _cd = true;
    }
    if (next2.sent !== void 0) {
      const _b = Boolean(next2.sent);
      if (_b !== this._vb0) {
        this._vb0 = _b;
        _cd = true;
      }
    }
    if (next2.dismissed !== void 0) {
      const _b = Boolean(next2.dismissed);
      if (_b !== this._vb1) {
        this._vb1 = _b;
        _cd = true;
      }
    }
    if (_cd) this._cls();
    if (next2.comment !== void 0) {
      const _s = next2.comment === null ? "Compare opens a blank pane when I have just one source." : String(next2.comment);
      if (_s !== this._dt0) {
        this._dt0 = _s;
        this._t0.data = _s;
      }
    }
    if (next2.errorMessage !== void 0) {
      const _s = next2.errorMessage === null ? "" : String(next2.errorMessage);
      if (_s !== this._dt1) {
        this._dt1 = _s;
        this._t1.data = _s;
      }
    }
    if (next2.submitLabel !== void 0) {
      const _s = next2.submitLabel === null ? "Send" : String(next2.submitLabel);
      if (_s !== this._dt2) {
        this._dt2 = _s;
        this._t2.data = _s;
      }
    }
    if (next2.message !== void 0) {
      const _s = next2.message === null ? "Thanks for the feedback! We\u2019ll get to this shortly." : String(next2.message);
      if (_s !== this._dt3) {
        this._dt3 = _s;
        this._t3.data = _s;
      }
    }
    if (next2.submitLabel !== void 0) {
      const _s = next2.submitLabel === null ? null : String(next2.submitLabel);
      if (_s !== this._da0) {
        this._da0 = _s;
        if (_s === null) this._a0.removeAttribute("aria-label");
        else this._a0.setAttribute("aria-label", _s);
      }
    }
  }
  destroy() {
    this.root.remove();
  }
};
function createSendFeedback(initial, existingRoot, opts) {
  return new _H_SendFeedback(initial, existingRoot, opts);
}
createSendFeedback.slotGaps = _sg_SendFeedback;
var _t_PrivateDraft = tpl('<div class="_pc_PrivateDraft_div_5906a11e_0"><div class="_pc_ResearchPage_div_fe4ec08c_0 _pc_inst_0307b932_0 v-idle"><header class="_pc_ResearchPage_header_c05acfa4_0"><div class="_pc_ResearchPage_div_12d3206b_0"><svg class="_pc_OmonoMark_svg_4d441e85_0 _pc_inst_c6859d21_0" aria-hidden="true" fill="none" stroke="currentColor" viewBox="0 0 28 28"><circle class="_pc_OmonoMark_circle_0e73ecbd_0" cx="14" cy="14" r="12.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_04eff5d3_0" cx="14" cy="14" r="8.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_21462c16_0" cx="14" cy="14" r="4.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_459a18f9_0" cx="14" cy="14" fill="currentColor" r="1.5" stroke="none"></circle></svg><span class="_pc_ResearchPage_span_4d6a47d4_0">Omono</span></div><button class="_pc_ResearchPage_button_56ef2276_0" aria-label="Open library" type="button"><svg class="_pc_LibraryIcon_svg_6fcf93f0_0 _pc_inst_89ac1779_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.4" viewBox="0 0 24 24"><path class="_pc_LibraryIcon_path_563b940a_0" d="M4 4v16M8 8v12M12 6v14M16 6l4 14"></path></svg></button></header><p class="_pc_ResearchPage_p_98fcd3b5_0">FIELD NOTES   /   04</p><h1 class="_pc_ResearchPage_h1_410b814d_0">Transit Corridor</h1><div class="_pc_ResearchPage_div_f711cdcc_0" aria-hidden="true"></div><div class="_pc_ResearchPage_div_b573c056_0"><button class="_pc_ResearchPage_button_f413ec07_0" type="button"><svg class="_pc_PanesIcon_svg_e17cb3f8_0 _pc_inst_7b4eb771_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.2" viewBox="0 0 16 16"><path class="_pc_PanesIcon_path_d72123ad_0" d="M2 3h12v10H2zM8 3v10"></path></svg><span class="_pc_ResearchPage_span_89ee12c9_0">Compare</span></button></div><div class="_pc_ResearchPage_div_c6cc0fc9_0"><div class="_pc_ResearchPage_div_ebf47a6e_0"><div class="_pc_CorridorMap_div_55082f3b_0 _pc_inst_82e42069_0" aria-label="Map of the proposed Nicollet transit alignment crossing the Mississippi" role="img"></div></div><div class="_pc_ResearchPage_div_7ce33345_0"></div></div><div class="_pc_ResearchPage_div_2c99eaf7_0"><p class="_pc_ResearchPage_p_39413756_0">Fig. 01    Proposed alignment</p><span class="_pc_ResearchPage_span_570350fc_0">1 source</span></div><article class="_pc_ResearchPage_article_7895ca6d_0"><h2 class="_pc_ResearchPage_h2_78774513_0">A new route through Nicollet</h2><p class="_pc_ResearchPage_p_6b13971d_0">The Metro Council approved a route along Nicollet Avenue, placing seven stations within a short walk of the south side.</p><p class="_pc_ResearchPage_p_81678c3c_0">City Clerk filing 8841 \xB7 12 Nov 2026</p></article></div><div class="_pc_PrivateDraft_div_0e6d4452_0"><div class="_pc_PrivateDraft_div_bd9b82ab_0"><div class="_pc_FeedbackComposer_div_ab1fdb75_0 _pc_inst_82a35206_0 v-strict" aria-label="Feedback" role="group"><h2 class="_pc_FeedbackComposer_h2_a580ef21_0">Feedback</h2><textarea class="_pc_FeedbackComposer_textarea_6a8c7b2f_0" aria-label="Comment" placeholder="Add a comment\u2026" rows="3">Compare opens a blank pane when I have just one source.</textarea><div class="_pc_FeedbackComposer_div_f7f872c7_0"><div class="_pc_FeedbackComposer_div_acbd37b1_0" aria-label="Spot 1: Compare button" role="img"><div class="_pc_FeedbackComposer_div_205037ba_0"><svg class="_pc_FeedbackComposer_svg_f706edd4_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.2" viewBox="0 0 16 16"><path class="_pc_FeedbackComposer_path_a8540c2e_0" d="M2 3h12v10H2zM8 3v10"></path></svg><span class="_pc_FeedbackComposer_span_4fc99826_0">Compare</span></div><span class="_pc_FeedbackComposer_span_4c126820_0">1</span></div><div class="_pc_FeedbackComposer_div_4e381a64_0" aria-label="Spot 2: Corridor map around the Nicollet stop" role="img"><div class="_pc_CorridorMap_div_55082f3b_0 _pc_inst_eaf1abb7_0 v-thumbnail" aria-label="Map of the proposed Nicollet transit alignment crossing the Mississippi" role="img"></div><span class="_pc_FeedbackComposer_span_753551b0_0">2</span></div><div class="_pc_FeedbackComposer_div_a4e5fde4_0" aria-label="Spot 3: Figure caption, Fig. 01, 1 source" role="img"><div class="_pc_FeedbackComposer_div_f9d3dda4_0"><span class="_pc_FeedbackComposer_span_db458577_0">Fig. 01</span><span class="_pc_FeedbackComposer_span_862b99ee_0">1 source</span></div><span class="_pc_FeedbackComposer_span_06a9fc08_0">3</span></div></div><p class="_pc_FeedbackComposer_p_12d3fdc3_0" role="alert"> </p><div class="_pc_FeedbackComposer_div_be870d19_0"><label class="_pc_FeedbackComposer_label_2ef25c67_0"><input class="_pc_FeedbackComposer_input_93fe86d3_0" aria-label="Cancel" name="cancel-feedback" type="checkbox"><span class="_pc_FeedbackComposer_span_19426722_0" aria-hidden="true">Cancel</span></label><label class="_pc_FeedbackComposer_label_ee7d7c6b_0"><input class="_pc_FeedbackComposer_input_bc021404_0" aria-label="Send" name="send-feedback" type="checkbox"><span class="_pc_FeedbackComposer_span_1a2bf2ed_0" aria-hidden="true">Send</span></label></div></div></div></div><div class="_pc_PrivateDraft_div_1671cf91_0"><div class="_pc_PointCue_div_f4a3fb0c_0 _pc_inst_b9a295c9_0 v-confirmation" role="status"><svg class="_pc_PointCue_svg_7dde3a9e_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.4" viewBox="0 0 16 16"><path class="_pc_PointCue_path_e338d847_0" d="M3 2.5 13 6.8 8.8 8.6 7 12.8Z"></path></svg><span class="_pc_PointCue_span_3e4eefc1_0">Thanks for the feedback! We\u2019ll get to this shortly.</span><label class="_pc_PointCue_label_11d2f1ad_0"><input class="_pc_PointCue_input_bc99d06f_0" aria-label="Exit feedback mode" name="exit-mode" type="checkbox"><span class="_pc_PointCue_span_7287ec20_0" aria-hidden="true">\xD7</span></label></div></div></div>', false);
var _sg_PrivateDraft = Object.freeze({ "spotItems": 8 });
var _H_PrivateDraft = class {
  slotGaps = _sg_PrivateDraft;
  constructor(initial, existingRoot, opts) {
    const root = existingRoot ?? _t_PrivateDraft();
    this.root = root;
    const _n0 = root.firstChild;
    const _n1 = _n0.firstChild;
    const _n2 = _n1.firstChild;
    const _n3 = _n2.firstChild;
    const _n4 = _n3.firstChild;
    const _n5 = _n4.nextSibling;
    const _n6 = _n5.nextSibling;
    const _n7 = _n6.nextSibling;
    const _n8 = _n3.nextSibling;
    const _n9 = _n2.nextSibling;
    const _n10 = _n9.firstChild;
    const _n11 = _n10.firstChild;
    const _n12 = _n1.nextSibling;
    const _n13 = _n12.nextSibling;
    const _n14 = _n13.nextSibling;
    const _n15 = _n14.nextSibling;
    const _n16 = _n15.firstChild;
    const _n17 = _n16.firstChild;
    const _n18 = _n17.firstChild;
    const _n19 = _n17.nextSibling;
    const _n20 = _n15.nextSibling;
    const _n21 = _n20.firstChild;
    const _n22 = _n21.firstChild;
    const _n23 = _n21.nextSibling;
    const _n24 = _n20.nextSibling;
    const _n25 = _n24.firstChild;
    const _n26 = _n25.nextSibling;
    const _n27 = _n24.nextSibling;
    const _n28 = _n27.firstChild;
    const _n29 = _n28.nextSibling;
    const _n30 = _n29.nextSibling;
    const _n31 = _n0.nextSibling;
    const _n32 = _n31.firstChild;
    const _n33 = _n32.firstChild;
    const _n34 = _n33.firstChild;
    const _n35 = _n34.nextSibling;
    const _n36 = _n35.firstChild;
    const _n37 = _n35.nextSibling;
    const _n38 = _n37.firstChild;
    const _n39 = _n38.firstChild;
    const _n40 = _n39.firstChild;
    const _n41 = _n40.firstChild;
    const _n42 = _n40.nextSibling;
    const _n43 = _n39.nextSibling;
    const _n44 = _n38.nextSibling;
    const _n45 = _n44.firstChild;
    const _n46 = _n45.nextSibling;
    const _n47 = _n44.nextSibling;
    const _n48 = _n47.firstChild;
    const _n49 = _n48.firstChild;
    const _n50 = _n49.nextSibling;
    const _n51 = _n48.nextSibling;
    const _n52 = _n37.nextSibling;
    const _n53 = _n52.firstChild;
    const _n54 = _n52.nextSibling;
    const _n55 = _n54.firstChild;
    const _n56 = _n55.firstChild;
    const _n57 = _n56.nextSibling;
    const _n58 = _n55.nextSibling;
    const _n59 = _n58.firstChild;
    const _n60 = _n59.nextSibling;
    const _n61 = _n60.firstChild;
    const _n62 = _n31.nextSibling;
    const _n63 = _n62.firstChild;
    const _n64 = _n63.firstChild;
    const _n65 = _n64.firstChild;
    const _n66 = _n64.nextSibling;
    const _n67 = _n66.firstChild;
    const _n68 = _n66.nextSibling;
    const _n69 = _n68.firstChild;
    const _n70 = _n69.nextSibling;
    this._t0 = _n36;
    this._dt0 = "Compare opens a blank pane when I have just one source.";
    this._t1 = _n53;
    this._dt1 = "";
    _n53.data = "";
    this._t2 = _n61;
    this._dt2 = "Send";
    this._t3 = _n67;
    this._dt3 = "Thanks for the feedback! We\u2019ll get to this shortly.";
    this._a0 = _n59;
    this._da0 = "Send";
    this.slots = _EMPTY;
    this.nodes = {
      "screen": root,
      "page": _n0,
      "nav": _n1,
      "brand": _n2,
      "root": _n3,
      "outer": _n4,
      "middle": _n5,
      "inner": _n6,
      "core": _n7,
      "wordmark": _n8,
      "libraryBtn": _n9,
      "books": _n11,
      "eyebrow": _n12,
      "title": _n13,
      "titleRedaction": _n14,
      "compare": _n15,
      "compareReady": _n16,
      "panes": _n18,
      "readyLabel": _n19,
      "artwork": _n20,
      "mapPane": _n21,
      "plate": _n22,
      "emptyPane": _n23,
      "caption": _n24,
      "figure": _n25,
      "sourceCount": _n26,
      "story": _n27,
      "headline": _n28,
      "body": _n29,
      "credit": _n30,
      "scrim": _n31,
      "sheetSpot": _n32,
      "sheet": _n33,
      "heading": _n34,
      "field": _n35,
      "spots": _n37,
      "compareSpot": _n38,
      "compareCrop": _n39,
      "panesIcon": _n40,
      "compareText": _n42,
      "comparePin": _n43,
      "mapSpot": _n44,
      "mapPin": _n46,
      "captionSpot": _n47,
      "captionCrop": _n48,
      "figureText": _n49,
      "sourceText": _n50,
      "captionPin": _n51,
      "errorNote": _n52,
      "footer": _n54,
      "cancel": _n55,
      "cancelInput": _n56,
      "cancelText": _n57,
      "send": _n58,
      "sendInput": _n59,
      "sendText": _n60,
      "confirmationSpot": _n62,
      "cue": _n69,
      "cursorIcon": _n64,
      "arrow": _n65,
      "cueText": _n66,
      "exit": _n68,
      "exitInput": _n69,
      "exitMark": _n70
    };
    this._vb0 = false;
    this._vb1 = false;
    this._sc = "";
    this.hasExitAnimation = false;
    if (initial) this.update(initial);
  }
  _cls() {
    let c = "_pc_PrivateDraft_div_5906a11e_0";
    if (this._vb0) c += " v-sent";
    if (this._vb1) c += " v-dismissed";
    if (this._sc) c += " " + this._sc;
    this.root.className = c;
  }
  setVar(cssVar, value) {
    if (value === void 0) this.root.style.removeProperty(cssVar);
    else this.root.style.setProperty(cssVar, String(value));
  }
  set_comment(v) {
    const _s0 = v == null ? "Compare opens a blank pane when I have just one source." : String(v);
    if (_s0 !== this._dt0) {
      this._dt0 = _s0;
      this._t0.data = _s0;
    }
  }
  set_dismissed(v) {
    const _b = Boolean(v);
    if (_b !== this._vb1) {
      this._vb1 = _b;
      this._cls();
    }
  }
  set_errorMessage(v) {
    const _s1 = v == null ? "" : String(v);
    if (_s1 !== this._dt1) {
      this._dt1 = _s1;
      this._t1.data = _s1;
    }
  }
  set_message(v) {
    const _s3 = v == null ? "Thanks for the feedback! We\u2019ll get to this shortly." : String(v);
    if (_s3 !== this._dt3) {
      this._dt3 = _s3;
      this._t3.data = _s3;
    }
  }
  set_sent(v) {
    const _b = Boolean(v);
    if (_b !== this._vb0) {
      this._vb0 = _b;
      this._cls();
    }
  }
  set_submitLabel(v) {
    const _s2 = v == null ? "Send" : String(v);
    if (_s2 !== this._dt2) {
      this._dt2 = _s2;
      this._t2.data = _s2;
    }
    const _sa0 = v == null ? null : String(v);
    if (_sa0 !== this._da0) {
      this._da0 = _sa0;
      if (_sa0 === null) this._a0.removeAttribute("aria-label");
      else this._a0.setAttribute("aria-label", _sa0);
    }
  }
  update(next2) {
    if (!next2) return;
    let _cd = false;
    const _sc = next2.$$scopeClassName;
    if (_sc !== void 0 && _sc !== this._sc) {
      this._sc = _sc || "";
      _cd = true;
    }
    if (next2.sent !== void 0) {
      const _b = Boolean(next2.sent);
      if (_b !== this._vb0) {
        this._vb0 = _b;
        _cd = true;
      }
    }
    if (next2.dismissed !== void 0) {
      const _b = Boolean(next2.dismissed);
      if (_b !== this._vb1) {
        this._vb1 = _b;
        _cd = true;
      }
    }
    if (_cd) this._cls();
    if (next2.comment !== void 0) {
      const _s = next2.comment === null ? "Compare opens a blank pane when I have just one source." : String(next2.comment);
      if (_s !== this._dt0) {
        this._dt0 = _s;
        this._t0.data = _s;
      }
    }
    if (next2.errorMessage !== void 0) {
      const _s = next2.errorMessage === null ? "" : String(next2.errorMessage);
      if (_s !== this._dt1) {
        this._dt1 = _s;
        this._t1.data = _s;
      }
    }
    if (next2.submitLabel !== void 0) {
      const _s = next2.submitLabel === null ? "Send" : String(next2.submitLabel);
      if (_s !== this._dt2) {
        this._dt2 = _s;
        this._t2.data = _s;
      }
    }
    if (next2.message !== void 0) {
      const _s = next2.message === null ? "Thanks for the feedback! We\u2019ll get to this shortly." : String(next2.message);
      if (_s !== this._dt3) {
        this._dt3 = _s;
        this._t3.data = _s;
      }
    }
    if (next2.submitLabel !== void 0) {
      const _s = next2.submitLabel === null ? null : String(next2.submitLabel);
      if (_s !== this._da0) {
        this._da0 = _s;
        if (_s === null) this._a0.removeAttribute("aria-label");
        else this._a0.setAttribute("aria-label", _s);
      }
    }
  }
  destroy() {
    this.root.remove();
  }
};
function createPrivateDraft(initial, existingRoot, opts) {
  return new _H_PrivateDraft(initial, existingRoot, opts);
}
createPrivateDraft.slotGaps = _sg_PrivateDraft;
var _t_TapToReport = tpl('<div class="_pc_TapToReport_div_b3e9121c_0"><div class="_pc_TapToReport_div_7e1eea2b_0"><div class="_pc_TapToReport_div_fb991e70_0" inert="true"><div class="_pc_ResearchPage_div_fe4ec08c_0 _pc_inst_ed011a27_0 v-pointing"><header class="_pc_ResearchPage_header_c05acfa4_0"><div class="_pc_ResearchPage_div_12d3206b_0"><svg class="_pc_OmonoMark_svg_4d441e85_0 _pc_inst_c6859d21_0" aria-hidden="true" fill="none" stroke="currentColor" viewBox="0 0 28 28"><circle class="_pc_OmonoMark_circle_0e73ecbd_0" cx="14" cy="14" r="12.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_04eff5d3_0" cx="14" cy="14" r="8.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_21462c16_0" cx="14" cy="14" r="4.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_459a18f9_0" cx="14" cy="14" fill="currentColor" r="1.5" stroke="none"></circle></svg><span class="_pc_ResearchPage_span_4d6a47d4_0">Omono</span></div><button class="_pc_ResearchPage_button_56ef2276_0" aria-label="Open library" type="button"><svg class="_pc_LibraryIcon_svg_6fcf93f0_0 _pc_inst_89ac1779_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.4" viewBox="0 0 24 24"><path class="_pc_LibraryIcon_path_563b940a_0" d="M4 4v16M8 8v12M12 6v14M16 6l4 14"></path></svg></button></header><p class="_pc_ResearchPage_p_98fcd3b5_0">FIELD NOTES   /   04</p><h1 class="_pc_ResearchPage_h1_410b814d_0">Transit Corridor</h1><div class="_pc_ResearchPage_div_f711cdcc_0" aria-hidden="true"></div><div class="_pc_ResearchPage_div_b573c056_0"><button class="_pc_ResearchPage_button_f413ec07_0" type="button"><svg class="_pc_PanesIcon_svg_e17cb3f8_0 _pc_inst_7b4eb771_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.2" viewBox="0 0 16 16"><path class="_pc_PanesIcon_path_d72123ad_0" d="M2 3h12v10H2zM8 3v10"></path></svg><span class="_pc_ResearchPage_span_89ee12c9_0">Compare</span></button></div><div class="_pc_ResearchPage_div_c6cc0fc9_0"><div class="_pc_ResearchPage_div_ebf47a6e_0"><div class="_pc_CorridorMap_div_55082f3b_0 _pc_inst_82e42069_0" aria-label="Map of the proposed Nicollet transit alignment crossing the Mississippi" role="img"></div></div><div class="_pc_ResearchPage_div_7ce33345_0"></div></div><div class="_pc_ResearchPage_div_2c99eaf7_0"><p class="_pc_ResearchPage_p_39413756_0">Fig. 01    Proposed alignment</p><span class="_pc_ResearchPage_span_570350fc_0">1 source</span></div><article class="_pc_ResearchPage_article_7895ca6d_0"><h2 class="_pc_ResearchPage_h2_78774513_0">A new route through Nicollet</h2><p class="_pc_ResearchPage_p_6b13971d_0">The Metro Council approved a route along Nicollet Avenue, placing seven stations within a short walk of the south side.</p><p class="_pc_ResearchPage_p_81678c3c_0">City Clerk filing 8841 \xB7 12 Nov 2026</p></article></div></div><div class="_pc_TapToReport_div_74c6713f_0"><input class="_pc_TapToReport_input_c57cfd8e_0" aria-label="Leave a comment" name="start-comment" type="checkbox"></div><form class="_pc_TapToReport_form_29100cf4_0" method="dialog"><div class="_pc_TapToReport_div_9b9d0b73_0"><div class="_pc_TapToReport_div_8a31e684_0"><div class="_pc_FeedbackComposer_div_ab1fdb75_0 _pc_inst_f8e6a619_0 v-strict v-requireComment" aria-label="Feedback" role="group"><h2 class="_pc_FeedbackComposer_h2_a580ef21_0">Feedback</h2><textarea class="_pc_FeedbackComposer_textarea_6a8c7b2f_0" aria-label="Comment" placeholder="Add a comment\u2026" rows="3"> </textarea><div class="_pc_FeedbackComposer_div_f7f872c7_0"><div class="_pc_FeedbackComposer_div_acbd37b1_0" aria-label="Spot 1: Compare button" role="img"><div class="_pc_FeedbackComposer_div_205037ba_0"><svg class="_pc_FeedbackComposer_svg_f706edd4_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.2" viewBox="0 0 16 16"><path class="_pc_FeedbackComposer_path_a8540c2e_0" d="M2 3h12v10H2zM8 3v10"></path></svg><span class="_pc_FeedbackComposer_span_4fc99826_0">Compare</span></div><span class="_pc_FeedbackComposer_span_4c126820_0">1</span></div><div class="_pc_FeedbackComposer_div_4e381a64_0" aria-label="Spot 2: Corridor map around the Nicollet stop" role="img"><div class="_pc_CorridorMap_div_55082f3b_0 _pc_inst_eaf1abb7_0 v-thumbnail" aria-label="Map of the proposed Nicollet transit alignment crossing the Mississippi" role="img"></div><span class="_pc_FeedbackComposer_span_753551b0_0">2</span></div><div class="_pc_FeedbackComposer_div_a4e5fde4_0" aria-label="Spot 3: Figure caption, Fig. 01, 1 source" role="img"><div class="_pc_FeedbackComposer_div_f9d3dda4_0"><span class="_pc_FeedbackComposer_span_db458577_0">Fig. 01</span><span class="_pc_FeedbackComposer_span_862b99ee_0">1 source</span></div><span class="_pc_FeedbackComposer_span_06a9fc08_0">3</span></div></div><p class="_pc_FeedbackComposer_p_12d3fdc3_0" role="alert"> </p><div class="_pc_FeedbackComposer_div_be870d19_0"><label class="_pc_FeedbackComposer_label_2ef25c67_0"><input class="_pc_FeedbackComposer_input_93fe86d3_0" aria-label="Cancel" name="cancel-feedback" type="checkbox"><span class="_pc_FeedbackComposer_span_19426722_0" aria-hidden="true">Cancel</span></label><label class="_pc_FeedbackComposer_label_ee7d7c6b_0"><input class="_pc_FeedbackComposer_input_bc021404_0" aria-label="Submit" name="send-feedback" type="checkbox"><span class="_pc_FeedbackComposer_span_1a2bf2ed_0" aria-hidden="true">Submit</span></label></div></div></div></div><div class="_pc_TapToReport_div_33c95b66_0"><button class="_pc_TapToReport_button_6e36afed_0" aria-label="Leave another comment" type="reset"></button></div></form><div class="_pc_TapToReport_div_bb844680_0"><div class="_pc_PointCue_div_f4a3fb0c_0 _pc_inst_460ae26a_0 v-closable" role="status"><svg class="_pc_PointCue_svg_7dde3a9e_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.4" viewBox="0 0 16 16"><path class="_pc_PointCue_path_e338d847_0" d="M3 2.5 13 6.8 8.8 8.6 7 12.8Z"></path></svg><span class="_pc_PointCue_span_3e4eefc1_0">Tap anything to leave feedback.</span><label class="_pc_PointCue_label_11d2f1ad_0"><input class="_pc_PointCue_input_bc99d06f_0" aria-label="Exit feedback mode" name="exit-mode" type="checkbox"><span class="_pc_PointCue_span_7287ec20_0" aria-hidden="true">\xD7</span></label></div></div><div class="_pc_TapToReport_div_c7cdee2f_0"><div class="_pc_PointCue_div_f4a3fb0c_0 _pc_inst_91a0724a_0 v-closable" role="status"><svg class="_pc_PointCue_svg_7dde3a9e_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.4" viewBox="0 0 16 16"><path class="_pc_PointCue_path_e338d847_0" d="M3 2.5 13 6.8 8.8 8.6 7 12.8Z"></path></svg><span class="_pc_PointCue_span_3e4eefc1_0">Thank you! Tap another item to comment.</span><label class="_pc_PointCue_label_11d2f1ad_0"><input class="_pc_PointCue_input_bc99d06f_0" aria-label="Exit feedback mode" name="exit-mode" type="checkbox"><span class="_pc_PointCue_span_7287ec20_0" aria-hidden="true">\xD7</span></label></div></div></div><div class="_pc_TapToReport_div_063e3e80_0"><div class="_pc_Step1_AmbientCorner_div_8ec500b1_0 _pc_inst_8e1fd752_0"><div class="_pc_ResearchPage_div_fe4ec08c_0 _pc_inst_67363087_0 v-idle"><header class="_pc_ResearchPage_header_c05acfa4_0"><div class="_pc_ResearchPage_div_12d3206b_0"><svg class="_pc_OmonoMark_svg_4d441e85_0 _pc_inst_c6859d21_0" aria-hidden="true" fill="none" stroke="currentColor" viewBox="0 0 28 28"><circle class="_pc_OmonoMark_circle_0e73ecbd_0" cx="14" cy="14" r="12.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_04eff5d3_0" cx="14" cy="14" r="8.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_21462c16_0" cx="14" cy="14" r="4.5" stroke-width="1"></circle><circle class="_pc_OmonoMark_circle_459a18f9_0" cx="14" cy="14" fill="currentColor" r="1.5" stroke="none"></circle></svg><span class="_pc_ResearchPage_span_4d6a47d4_0">Omono</span></div><button class="_pc_ResearchPage_button_56ef2276_0" aria-label="Open library" type="button"><svg class="_pc_LibraryIcon_svg_6fcf93f0_0 _pc_inst_89ac1779_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.4" viewBox="0 0 24 24"><path class="_pc_LibraryIcon_path_563b940a_0" d="M4 4v16M8 8v12M12 6v14M16 6l4 14"></path></svg></button></header><p class="_pc_ResearchPage_p_98fcd3b5_0">FIELD NOTES   /   04</p><h1 class="_pc_ResearchPage_h1_410b814d_0">Transit Corridor</h1><div class="_pc_ResearchPage_div_f711cdcc_0" aria-hidden="true"></div><div class="_pc_ResearchPage_div_b573c056_0"><button class="_pc_ResearchPage_button_f413ec07_0" type="button"><svg class="_pc_PanesIcon_svg_e17cb3f8_0 _pc_inst_7b4eb771_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.2" viewBox="0 0 16 16"><path class="_pc_PanesIcon_path_d72123ad_0" d="M2 3h12v10H2zM8 3v10"></path></svg><span class="_pc_ResearchPage_span_89ee12c9_0">Compare</span></button></div><div class="_pc_ResearchPage_div_c6cc0fc9_0"><div class="_pc_ResearchPage_div_ebf47a6e_0"><div class="_pc_CorridorMap_div_55082f3b_0 _pc_inst_82e42069_0" aria-label="Map of the proposed Nicollet transit alignment crossing the Mississippi" role="img"></div></div><div class="_pc_ResearchPage_div_7ce33345_0"></div></div><div class="_pc_ResearchPage_div_2c99eaf7_0"><p class="_pc_ResearchPage_p_39413756_0">Fig. 01    Proposed alignment</p><span class="_pc_ResearchPage_span_570350fc_0">1 source</span></div><article class="_pc_ResearchPage_article_7895ca6d_0"><h2 class="_pc_ResearchPage_h2_78774513_0">A new route through Nicollet</h2><p class="_pc_ResearchPage_p_6b13971d_0">The Metro Council approved a route along Nicollet Avenue, placing seven stations within a short walk of the south side.</p><p class="_pc_ResearchPage_p_81678c3c_0">City Clerk filing 8841 \xB7 12 Nov 2026</p></article></div><div class="_pc_Step1_AmbientCorner_div_c3ce726e_0"><button class="_pc_CornerTrigger_button_0cb4f52a_0 _pc_inst_50da9773_0" aria-haspopup="dialog" type="button"><span class="_pc_CornerTrigger_span_94ee553e_0" aria-hidden="true"></span><span class="_pc_CornerTrigger_span_2585638c_0">Feedback</span></button></div></div></div></div>', false);
var _sg_TapToReport = Object.freeze({ "spotItems": 8 });
var _H_TapToReport = class {
  slotGaps = _sg_TapToReport;
  constructor(initial, existingRoot, opts) {
    const root = existingRoot ?? _t_TapToReport();
    this.root = root;
    const _n0 = root.firstChild;
    const _n1 = _n0.firstChild;
    const _n2 = _n1.firstChild;
    const _n3 = _n2.firstChild;
    const _n4 = _n3.firstChild;
    const _n5 = _n4.firstChild;
    const _n6 = _n5.firstChild;
    const _n7 = _n6.nextSibling;
    const _n8 = _n7.nextSibling;
    const _n9 = _n8.nextSibling;
    const _n10 = _n5.nextSibling;
    const _n11 = _n4.nextSibling;
    const _n12 = _n11.firstChild;
    const _n13 = _n12.firstChild;
    const _n14 = _n3.nextSibling;
    const _n15 = _n14.nextSibling;
    const _n16 = _n15.nextSibling;
    const _n17 = _n16.nextSibling;
    const _n18 = _n17.firstChild;
    const _n19 = _n18.firstChild;
    const _n20 = _n19.firstChild;
    const _n21 = _n19.nextSibling;
    const _n22 = _n17.nextSibling;
    const _n23 = _n22.firstChild;
    const _n24 = _n23.firstChild;
    const _n25 = _n23.nextSibling;
    const _n26 = _n22.nextSibling;
    const _n27 = _n26.firstChild;
    const _n28 = _n27.nextSibling;
    const _n29 = _n26.nextSibling;
    const _n30 = _n29.firstChild;
    const _n31 = _n30.nextSibling;
    const _n32 = _n31.nextSibling;
    const _n33 = _n1.nextSibling;
    const _n34 = _n33.firstChild;
    const _n35 = _n33.nextSibling;
    const _n36 = _n35.firstChild;
    const _n37 = _n36.firstChild;
    const _n38 = _n37.firstChild;
    const _n39 = _n38.firstChild;
    const _n40 = _n39.nextSibling;
    const _n41 = _n40.firstChild;
    const _n42 = _n40.nextSibling;
    const _n43 = _n42.firstChild;
    const _n44 = _n43.firstChild;
    const _n45 = _n44.firstChild;
    const _n46 = _n45.firstChild;
    const _n47 = _n45.nextSibling;
    const _n48 = _n44.nextSibling;
    const _n49 = _n43.nextSibling;
    const _n50 = _n49.firstChild;
    const _n51 = _n50.nextSibling;
    const _n52 = _n49.nextSibling;
    const _n53 = _n52.firstChild;
    const _n54 = _n53.firstChild;
    const _n55 = _n54.nextSibling;
    const _n56 = _n53.nextSibling;
    const _n57 = _n42.nextSibling;
    const _n58 = _n57.firstChild;
    const _n59 = _n57.nextSibling;
    const _n60 = _n59.firstChild;
    const _n61 = _n60.firstChild;
    const _n62 = _n61.nextSibling;
    const _n63 = _n60.nextSibling;
    const _n64 = _n63.firstChild;
    const _n65 = _n64.nextSibling;
    const _n66 = _n65.firstChild;
    const _n67 = _n36.nextSibling;
    const _n68 = _n67.firstChild;
    const _n69 = _n35.nextSibling;
    const _n70 = _n69.firstChild;
    const _n71 = _n70.firstChild;
    const _n72 = _n71.firstChild;
    const _n73 = _n71.nextSibling;
    const _n74 = _n73.firstChild;
    const _n75 = _n73.nextSibling;
    const _n76 = _n75.firstChild;
    const _n77 = _n76.nextSibling;
    const _n78 = _n69.nextSibling;
    const _n79 = _n78.firstChild;
    const _n80 = _n79.firstChild;
    const _n81 = _n80.firstChild;
    const _n82 = _n80.nextSibling;
    const _n83 = _n82.firstChild;
    const _n84 = _n82.nextSibling;
    const _n85 = _n84.firstChild;
    const _n86 = _n85.nextSibling;
    const _n87 = _n0.nextSibling;
    const _n88 = _n87.firstChild;
    const _n89 = _n88.firstChild;
    const _n90 = _n89.firstChild;
    const _n91 = _n90.firstChild;
    const _n92 = _n91.firstChild;
    const _n93 = _n92.firstChild;
    const _n94 = _n93.nextSibling;
    const _n95 = _n94.nextSibling;
    const _n96 = _n95.nextSibling;
    const _n97 = _n92.nextSibling;
    const _n98 = _n91.nextSibling;
    const _n99 = _n98.firstChild;
    const _n100 = _n99.firstChild;
    const _n101 = _n90.nextSibling;
    const _n102 = _n101.nextSibling;
    const _n103 = _n102.nextSibling;
    const _n104 = _n103.nextSibling;
    const _n105 = _n104.firstChild;
    const _n106 = _n105.firstChild;
    const _n107 = _n106.firstChild;
    const _n108 = _n106.nextSibling;
    const _n109 = _n104.nextSibling;
    const _n110 = _n109.firstChild;
    const _n111 = _n110.firstChild;
    const _n112 = _n110.nextSibling;
    const _n113 = _n109.nextSibling;
    const _n114 = _n113.firstChild;
    const _n115 = _n114.nextSibling;
    const _n116 = _n113.nextSibling;
    const _n117 = _n116.firstChild;
    const _n118 = _n117.nextSibling;
    const _n119 = _n118.nextSibling;
    const _n120 = _n89.nextSibling;
    const _n121 = _n120.firstChild;
    const _n122 = _n121.firstChild;
    const _n123 = _n122.nextSibling;
    const _n124 = _n123.firstChild;
    this._t0 = _n41;
    this._dt0 = "";
    _n41.data = "";
    this._t1 = _n58;
    this._dt1 = "";
    _n58.data = "";
    this._t2 = _n66;
    this._dt2 = "Submit";
    this._t3 = _n74;
    this._dt3 = "Tap anything to leave feedback.";
    this._t4 = _n83;
    this._dt4 = "Thank you! Tap another item to comment.";
    this._t5 = _n124;
    this._dt5 = "Feedback";
    this._a0 = _n64;
    this._da0 = "Submit";
    this.slots = _EMPTY;
    this.nodes = {
      "screen": root,
      "editMode": _n0,
      "backdrop": _n1,
      "page": _n2,
      "nav": _n3,
      "brand": _n4,
      "root": _n5,
      "outer": _n6,
      "middle": _n7,
      "inner": _n8,
      "core": _n9,
      "wordmark": _n10,
      "libraryBtn": _n11,
      "books": _n13,
      "eyebrow": _n14,
      "title": _n15,
      "titleRedaction": _n16,
      "compare": _n17,
      "compareReady": _n18,
      "panes": _n20,
      "readyLabel": _n21,
      "artwork": _n22,
      "mapPane": _n23,
      "plate": _n24,
      "emptyPane": _n25,
      "caption": _n26,
      "figure": _n27,
      "sourceCount": _n28,
      "story": _n29,
      "headline": _n30,
      "body": _n31,
      "credit": _n32,
      "startLayer": _n33,
      "startInput": _n34,
      "draft": _n35,
      "scrim": _n36,
      "sheetSpot": _n37,
      "sheet": _n38,
      "heading": _n39,
      "field": _n40,
      "spots": _n42,
      "compareSpot": _n43,
      "compareCrop": _n44,
      "panesIcon": _n45,
      "compareText": _n47,
      "comparePin": _n48,
      "mapSpot": _n49,
      "mapPin": _n51,
      "captionSpot": _n52,
      "captionCrop": _n53,
      "figureText": _n54,
      "sourceText": _n55,
      "captionPin": _n56,
      "errorNote": _n57,
      "footer": _n59,
      "cancel": _n60,
      "cancelInput": _n61,
      "cancelText": _n62,
      "send": _n63,
      "sendInput": _n64,
      "sendText": _n65,
      "againLayer": _n67,
      "againButton": _n68,
      "promptSpot": _n69,
      "cue": _n76,
      "cursorIcon": _n71,
      "arrow": _n72,
      "cueText": _n73,
      "exit": _n75,
      "exitInput": _n76,
      "exitMark": _n77,
      "thanksSpot": _n78,
      "idleHost": _n87,
      "corner": _n120,
      "trigger": _n121,
      "glider": _n122,
      "labelText": _n123
    };
    this._vb0 = false;
    this._vb1 = false;
    this._vb2 = false;
    this._vb3 = false;
    this._vb4 = false;
    this._vb5 = false;
    this._vb6 = false;
    this._sc = "";
    this.hasExitAnimation = false;
    if (initial) this.update(initial);
  }
  setVar(cssVar, value) {
    if (value === void 0) this.root.style.removeProperty(cssVar);
    else this.root.style.setProperty(cssVar, String(value));
  }
  set_againFocused(v) {
    const _b = Boolean(v);
    if (_b !== this._vb6) {
      this._vb6 = _b;
      this.root.classList.toggle("v-againFocused", _b);
    }
  }
  set_comment(v) {
    const _s0 = v == null ? "" : String(v);
    if (_s0 !== this._dt0) {
      this._dt0 = _s0;
      this._t0.data = _s0;
    }
  }
  set_dismissed(v) {
    const _b = Boolean(v);
    if (_b !== this._vb3) {
      this._vb3 = _b;
      this.root.classList.toggle("v-dismissed", _b);
    }
  }
  set_errorMessage(v) {
    const _s1 = v == null ? "" : String(v);
    if (_s1 !== this._dt1) {
      this._dt1 = _s1;
      this._t1.data = _s1;
    }
  }
  set_exited(v) {
    const _b = Boolean(v);
    if (_b !== this._vb4) {
      this._vb4 = _b;
      this.root.classList.toggle("v-exited", _b);
    }
  }
  set_label(v) {
    const _s5 = v == null ? "Feedback" : String(v);
    if (_s5 !== this._dt5) {
      this._dt5 = _s5;
      this._t5.data = _s5;
    }
  }
  set_message(v) {
    const _s3 = v == null ? "Tap anything to leave feedback." : String(v);
    if (_s3 !== this._dt3) {
      this._dt3 = _s3;
      this._t3.data = _s3;
    }
    const _s4 = v == null ? "Thank you! Tap another item to comment." : String(v);
    if (_s4 !== this._dt4) {
      this._dt4 = _s4;
      this._t4.data = _s4;
    }
  }
  set_promptHidden(v) {
    const _b = Boolean(v);
    if (_b !== this._vb1) {
      this._vb1 = _b;
      this.root.classList.toggle("v-promptHidden", _b);
    }
  }
  set_sent(v) {
    const _b = Boolean(v);
    if (_b !== this._vb2) {
      this._vb2 = _b;
      this.root.classList.toggle("v-sent", _b);
    }
  }
  set_startFocused(v) {
    const _b = Boolean(v);
    if (_b !== this._vb5) {
      this._vb5 = _b;
      this.root.classList.toggle("v-startFocused", _b);
    }
  }
  set_started(v) {
    const _b = Boolean(v);
    if (_b !== this._vb0) {
      this._vb0 = _b;
      this.root.classList.toggle("v-started", _b);
    }
  }
  set_submitLabel(v) {
    const _s2 = v == null ? "Submit" : String(v);
    if (_s2 !== this._dt2) {
      this._dt2 = _s2;
      this._t2.data = _s2;
    }
    const _sa0 = v == null ? null : String(v);
    if (_sa0 !== this._da0) {
      this._da0 = _sa0;
      if (_sa0 === null) this._a0.removeAttribute("aria-label");
      else this._a0.setAttribute("aria-label", _sa0);
    }
  }
  update(next2) {
    if (!next2) return;
    const _sc = next2.$$scopeClassName;
    if (_sc !== void 0 && _sc !== this._sc) {
      if (this._sc) this.root.classList.remove(this._sc);
      this._sc = _sc || "";
      if (this._sc) this.root.classList.add(this._sc);
    }
    if (next2.started !== void 0) {
      const _b = Boolean(next2.started);
      if (_b !== this._vb0) {
        this._vb0 = _b;
        this.root.classList.toggle("v-started", _b);
      }
    }
    if (next2.promptHidden !== void 0) {
      const _b = Boolean(next2.promptHidden);
      if (_b !== this._vb1) {
        this._vb1 = _b;
        this.root.classList.toggle("v-promptHidden", _b);
      }
    }
    if (next2.sent !== void 0) {
      const _b = Boolean(next2.sent);
      if (_b !== this._vb2) {
        this._vb2 = _b;
        this.root.classList.toggle("v-sent", _b);
      }
    }
    if (next2.dismissed !== void 0) {
      const _b = Boolean(next2.dismissed);
      if (_b !== this._vb3) {
        this._vb3 = _b;
        this.root.classList.toggle("v-dismissed", _b);
      }
    }
    if (next2.exited !== void 0) {
      const _b = Boolean(next2.exited);
      if (_b !== this._vb4) {
        this._vb4 = _b;
        this.root.classList.toggle("v-exited", _b);
      }
    }
    if (next2.startFocused !== void 0) {
      const _b = Boolean(next2.startFocused);
      if (_b !== this._vb5) {
        this._vb5 = _b;
        this.root.classList.toggle("v-startFocused", _b);
      }
    }
    if (next2.againFocused !== void 0) {
      const _b = Boolean(next2.againFocused);
      if (_b !== this._vb6) {
        this._vb6 = _b;
        this.root.classList.toggle("v-againFocused", _b);
      }
    }
    if (next2.comment !== void 0) {
      const _s = next2.comment === null ? "" : String(next2.comment);
      if (_s !== this._dt0) {
        this._dt0 = _s;
        this._t0.data = _s;
      }
    }
    if (next2.errorMessage !== void 0) {
      const _s = next2.errorMessage === null ? "" : String(next2.errorMessage);
      if (_s !== this._dt1) {
        this._dt1 = _s;
        this._t1.data = _s;
      }
    }
    if (next2.submitLabel !== void 0) {
      const _s = next2.submitLabel === null ? "Submit" : String(next2.submitLabel);
      if (_s !== this._dt2) {
        this._dt2 = _s;
        this._t2.data = _s;
      }
    }
    if (next2.message !== void 0) {
      const _s = next2.message === null ? "Tap anything to leave feedback." : String(next2.message);
      if (_s !== this._dt3) {
        this._dt3 = _s;
        this._t3.data = _s;
      }
    }
    if (next2.message !== void 0) {
      const _s = next2.message === null ? "Thank you! Tap another item to comment." : String(next2.message);
      if (_s !== this._dt4) {
        this._dt4 = _s;
        this._t4.data = _s;
      }
    }
    if (next2.label !== void 0) {
      const _s = next2.label === null ? "Feedback" : String(next2.label);
      if (_s !== this._dt5) {
        this._dt5 = _s;
        this._t5.data = _s;
      }
    }
    if (next2.submitLabel !== void 0) {
      const _s = next2.submitLabel === null ? null : String(next2.submitLabel);
      if (_s !== this._da0) {
        this._da0 = _s;
        if (_s === null) this._a0.removeAttribute("aria-label");
        else this._a0.setAttribute("aria-label", _s);
      }
    }
  }
  destroy() {
    this.root.remove();
  }
};
function createTapToReport(initial, existingRoot, opts) {
  return new _H_TapToReport(initial, existingRoot, opts);
}
createTapToReport.slotGaps = _sg_TapToReport;
var _t_CornerTrigger = tpl('<button class="_pc_CornerTrigger_button_0cb4f52a_0" aria-haspopup="dialog" type="button"><span class="_pc_CornerTrigger_span_94ee553e_0" aria-hidden="true"></span><span class="_pc_CornerTrigger_span_2585638c_0">Feedback</span></button>', false);
var _H_CornerTrigger = class {
  constructor(initial, existingRoot, opts) {
    const root = existingRoot ?? _t_CornerTrigger();
    this.root = root;
    const _n0 = root.firstChild;
    const _n1 = _n0.nextSibling;
    const _n2 = _n1.firstChild;
    this._t0 = _n2;
    this._dt0 = "Feedback";
    this.slots = _EMPTY;
    this._sig = null;
    this._sigWired = null;
    this._sigClean = null;
    this._se0 = root;
    this.nodes = {
      "trigger": root,
      "glider": _n0,
      "labelText": _n1,
      "opened": root
    };
    this.primaryControl = root;
    this._sc = "";
    this.hasExitAnimation = false;
    if (initial) this.update(initial);
  }
  _cls() {
    let c = "_pc_CornerTrigger_button_0cb4f52a_0";
    if (this._sc) c += " " + this._sc;
    this.root.className = c;
  }
  setVar(cssVar, value) {
    if (value === void 0) this.root.style.removeProperty(cssVar);
    else this.root.style.setProperty(cssVar, String(value));
  }
  set_label(v) {
    const _s0 = v == null ? "Feedback" : String(v);
    if (_s0 !== this._dt0) {
      this._dt0 = _s0;
      this._t0.data = _s0;
    }
  }
  update(next2) {
    if (!next2) return;
    let _cd = false;
    const _sc = next2.$$scopeClassName;
    if (_sc !== void 0 && _sc !== this._sc) {
      this._sc = _sc || "";
      _cd = true;
    }
    if (_cd) this._cls();
    if (next2.label !== void 0) {
      const _s = next2.label === null ? "Feedback" : String(next2.label);
      if (_s !== this._dt0) {
        this._dt0 = _s;
        this._t0.data = _s;
      }
    }
  }
  _emitSig(name, payload) {
    const _s = this._sig?.get(name);
    if (_s) for (const _f of _s) _f(payload);
  }
  onSignal(name, fn) {
    if (!this._sig) this._sig = /* @__PURE__ */ new Map();
    let _s = this._sig.get(name);
    if (!_s) {
      _s = /* @__PURE__ */ new Set();
      this._sig.set(name, _s);
    }
    _s.add(fn);
    if (!this._sigWired) this._sigWired = /* @__PURE__ */ new Set();
    if (!this._sigClean) this._sigClean = [];
    if (name === "opened" && !this._sigWired.has("c0") && this._se0) {
      this._sigWired.add("c0");
      const _el = this._se0;
      const _l = (ev) => {
        this._emitSig("opened", { shiftKey: !!ev.shiftKey, metaKey: !!ev.metaKey, ctrlKey: !!ev.ctrlKey, altKey: !!ev.altKey, stack: !!(ev.metaKey || ev.ctrlKey || ev.shiftKey) });
      };
      _el.addEventListener("click", _l);
      this._sigClean.push(() => _el.removeEventListener("click", _l));
    }
    return () => {
      _s.delete(fn);
    };
  }
  setSignalDisabled(name, disabled) {
    if (name === "opened") setControlDisabled(this._se0, disabled);
  }
  destroy() {
    if (this._sigClean) {
      for (let i = 0; i < this._sigClean.length; i++) this._sigClean[i]();
      this._sigClean.length = 0;
    }
    if (this._sig) this._sig.clear();
    if (this._sigWired) this._sigWired.clear();
    this.root.remove();
  }
};
function createCornerTrigger(initial, existingRoot, opts) {
  return new _H_CornerTrigger(initial, existingRoot, opts);
}
createCornerTrigger.intrinsicHeight = 44;
var _t_Pin = tpl('<button class="_pc_Pin_button_e73d2819_0" aria-label="Note 1" type="button"><span class="_pc_Pin_span_d90adc3a_0">1</span></button>', false);
var _H_Pin = class {
  constructor(initial, existingRoot, opts) {
    const root = existingRoot ?? _t_Pin();
    this.root = root;
    const _n0 = root.firstChild;
    const _n1 = _n0.firstChild;
    this._t0 = _n1;
    this._dt0 = "1";
    this._a0 = root;
    this._da0 = "Note 1";
    this.slots = _EMPTY;
    this.nodes = {
      "pin": root,
      "mark": _n0
    };
    this.primaryControl = root;
    this._sc = "";
    this.hasExitAnimation = false;
    if (initial) this.update(initial);
  }
  _cls() {
    let c = "_pc_Pin_button_e73d2819_0";
    if (this._sc) c += " " + this._sc;
    this.root.className = c;
  }
  setVar(cssVar, value) {
    if (value === void 0) this.root.style.removeProperty(cssVar);
    else this.root.style.setProperty(cssVar, String(value));
  }
  set_label(v) {
    const _sa0 = v == null ? null : String(v);
    if (_sa0 !== this._da0) {
      this._da0 = _sa0;
      if (_sa0 === null) this._a0.removeAttribute("aria-label");
      else this._a0.setAttribute("aria-label", _sa0);
    }
  }
  set_number(v) {
    const _s0 = v == null ? "1" : String(v);
    if (_s0 !== this._dt0) {
      this._dt0 = _s0;
      this._t0.data = _s0;
    }
  }
  update(next2) {
    if (!next2) return;
    let _cd = false;
    const _sc = next2.$$scopeClassName;
    if (_sc !== void 0 && _sc !== this._sc) {
      this._sc = _sc || "";
      _cd = true;
    }
    if (_cd) this._cls();
    if (next2.number !== void 0) {
      const _s = next2.number === null ? "1" : String(next2.number);
      if (_s !== this._dt0) {
        this._dt0 = _s;
        this._t0.data = _s;
      }
    }
    if (next2.label !== void 0) {
      const _s = next2.label === null ? null : String(next2.label);
      if (_s !== this._da0) {
        this._da0 = _s;
        if (_s === null) this._a0.removeAttribute("aria-label");
        else this._a0.setAttribute("aria-label", _s);
      }
    }
  }
  destroy() {
    this.root.remove();
  }
};
function createPin(initial, existingRoot, opts) {
  return new _H_Pin(initial, existingRoot, opts);
}
createPin.intrinsicHeight = 44;
var _t_PointCue = tpl('<div class="_pc_PointCue_div_f4a3fb0c_0" role="status"><svg class="_pc_PointCue_svg_7dde3a9e_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.4" viewBox="0 0 16 16"><path class="_pc_PointCue_path_e338d847_0" d="M3 2.5 13 6.8 8.8 8.6 7 12.8Z"></path></svg><span class="_pc_PointCue_span_3e4eefc1_0">Select a spot to leave a comment.</span><label class="_pc_PointCue_label_11d2f1ad_0"><input class="_pc_PointCue_input_bc99d06f_0" aria-label="Exit feedback mode" name="exit-mode" type="checkbox"><span class="_pc_PointCue_span_7287ec20_0" aria-hidden="true">\xD7</span></label></div>', false);
var _H_PointCue = class {
  constructor(initial, existingRoot, opts) {
    const root = existingRoot ?? _t_PointCue();
    this.root = root;
    const _n0 = root.firstChild;
    const _n1 = _n0.firstChild;
    const _n2 = _n0.nextSibling;
    const _n3 = _n2.firstChild;
    const _n4 = _n2.nextSibling;
    const _n5 = _n4.firstChild;
    const _n6 = _n5.nextSibling;
    this._t0 = _n3;
    this._dt0 = "Select a spot to leave a comment.";
    this.slots = _EMPTY;
    this._sig = null;
    this._sigWired = null;
    this._sigClean = null;
    this._ie0 = _n5;
    this._ib0 = null;
    this.nodes = {
      "cue": root,
      "cursorIcon": _n0,
      "arrow": _n1,
      "cueText": _n2,
      "exit": _n4,
      "exitInput": _n5,
      "exitMark": _n6,
      "exited": _n5
    };
    this.primaryControl = _n5;
    this._vb0 = false;
    this._vb1 = false;
    this._vb2 = false;
    this._sc = "";
    this.hasExitAnimation = true;
    if (initial) this.update(initial);
  }
  _cls() {
    let c = "_pc_PointCue_div_f4a3fb0c_0";
    if (this._vb0) c += " v-confirmation";
    if (this._vb1) c += " v-closable";
    if (this._vb2) c += " v-exitFocused";
    if (this._sc) c += " " + this._sc;
    this.root.className = c;
  }
  setVar(cssVar, value) {
    if (value === void 0) this.root.style.removeProperty(cssVar);
    else this.root.style.setProperty(cssVar, String(value));
  }
  set_closable(v) {
    const _b = Boolean(v);
    if (_b !== this._vb1) {
      this._vb1 = _b;
      this._cls();
    }
  }
  set_confirmation(v) {
    const _b = Boolean(v);
    if (_b !== this._vb0) {
      this._vb0 = _b;
      this._cls();
    }
  }
  set_exitFocused(v) {
    const _b = Boolean(v);
    if (_b !== this._vb2) {
      this._vb2 = _b;
      this._cls();
    }
  }
  set_message(v) {
    const _s0 = v == null ? "Select a spot to leave a comment." : String(v);
    if (_s0 !== this._dt0) {
      this._dt0 = _s0;
      this._t0.data = _s0;
    }
  }
  update(next2) {
    if (!next2) return;
    let _cd = false;
    const _sc = next2.$$scopeClassName;
    if (_sc !== void 0 && _sc !== this._sc) {
      this._sc = _sc || "";
      _cd = true;
    }
    if (next2.confirmation !== void 0) {
      const _b = Boolean(next2.confirmation);
      if (_b !== this._vb0) {
        this._vb0 = _b;
        _cd = true;
      }
    }
    if (next2.closable !== void 0) {
      const _b = Boolean(next2.closable);
      if (_b !== this._vb1) {
        this._vb1 = _b;
        _cd = true;
      }
    }
    if (next2.exitFocused !== void 0) {
      const _b = Boolean(next2.exitFocused);
      if (_b !== this._vb2) {
        this._vb2 = _b;
        _cd = true;
      }
    }
    if (_cd) this._cls();
    if (next2.message !== void 0) {
      const _s = next2.message === null ? "Select a spot to leave a comment." : String(next2.message);
      if (_s !== this._dt0) {
        this._dt0 = _s;
        this._t0.data = _s;
      }
    }
  }
  _emitSig(name, payload) {
    const _s = this._sig?.get(name);
    if (_s) for (const _f of _s) _f(payload);
  }
  onSignal(name, fn) {
    if (!this._sig) this._sig = /* @__PURE__ */ new Map();
    let _s = this._sig.get(name);
    if (!_s) {
      _s = /* @__PURE__ */ new Set();
      this._sig.set(name, _s);
    }
    _s.add(fn);
    if (!this._sigWired) this._sigWired = /* @__PURE__ */ new Set();
    if (!this._sigClean) this._sigClean = [];
    if (name === "exited" && !this._ib0 && this._ie0) {
      this._ib0 = bindInput(this._ie0, { onChange: (v) => this._emitSig("exited", { "value": v }) });
      this._sigClean.push(() => {
        if (this._ib0) {
          this._ib0.destroy();
          this._ib0 = null;
        }
      });
    }
    return () => {
      _s.delete(fn);
    };
  }
  setSignalDisabled(name, disabled) {
    if (name === "exited") setControlDisabled(this._ie0, disabled);
  }
  destroy() {
    if (this._sigClean) {
      for (let i = 0; i < this._sigClean.length; i++) this._sigClean[i]();
      this._sigClean.length = 0;
    }
    if (this._sig) this._sig.clear();
    if (this._sigWired) this._sigWired.clear();
    this.root.remove();
  }
};
function createPointCue(initial, existingRoot, opts) {
  return new _H_PointCue(initial, existingRoot, opts);
}
var _t_EditablePin = tpl('<div class="_pc_EditablePin_div_78fe6285_0 v-center"><span class="_pc_EditablePin_span_52be1128_0" aria-hidden="true">1</span><input class="_pc_EditablePin_input_2b7c5d29_0" aria-label="Select pin 1" name="edit-pin" type="radio"><div class="_pc_EditablePin_div_5b77af6a_0"><input class="_pc_EditablePin_input_cd2684bd_0" aria-label="Edit comment" type="text" value="Note"><label class="_pc_EditablePin_label_c5b0e3be_0"><input class="_pc_EditablePin_input_d71d54dd_0" aria-label="Remove pin 1" name="remove-pin" type="checkbox"><span class="_pc_EditablePin_span_c5d0790d_0" aria-hidden="true">\xD7</span><span class="_pc_EditablePin_span_06f80834_0">Remove pin</span></label></div></div>', false);
var _H_EditablePin = class {
  constructor(initial, existingRoot, opts) {
    const root = existingRoot ?? _t_EditablePin();
    this.root = root;
    const _n0 = root.firstChild;
    const _n1 = _n0.firstChild;
    const _n2 = _n0.nextSibling;
    const _n3 = _n2.nextSibling;
    const _n4 = _n3.firstChild;
    const _n5 = _n4.nextSibling;
    const _n6 = _n5.firstChild;
    const _n7 = _n6.nextSibling;
    const _n8 = _n7.nextSibling;
    this._t0 = _n1;
    this._dt0 = "1";
    this._a0 = _n2;
    this._da0 = "Select pin 1";
    this._a1 = _n2;
    this._da1 = void 0;
    this._a2 = _n4;
    this._da2 = "Note";
    this._a3 = _n6;
    this._da3 = "Remove pin 1";
    this.slots = _EMPTY;
    this.nodes = {
      "root": root,
      "mark": _n0,
      "select": _n2,
      "panel": _n3,
      "comment": _n4,
      "remove": _n5,
      "removeInput": _n6,
      "cross": _n7,
      "removeText": _n8
    };
    this._ve0 = "center";
    this._vb1 = false;
    this._vb2 = false;
    this._vb3 = false;
    this._vb4 = false;
    this._sc = "";
    this.hasExitAnimation = false;
    if (initial) this.update(initial);
  }
  setVar(cssVar, value) {
    if (value === void 0) this.root.style.removeProperty(cssVar);
    else this.root.style.setProperty(cssVar, String(value));
  }
  set_align(v) {
    const _e = v ?? "center";
    if (_e !== this._ve0) {
      this.root.classList.remove("v-" + this._ve0);
      this._ve0 = _e;
      this.root.classList.add("v-" + _e);
    }
  }
  set_note(v) {
    const _va2 = v == null ? "" : String(v);
    if (_va2 !== this._da2) {
      this._da2 = _va2;
      if (this._a2.value !== _va2) this._a2.value = _va2;
    }
  }
  set_number(v) {
    const _s0 = v == null ? "1" : String(v);
    if (_s0 !== this._dt0) {
      this._dt0 = _s0;
      this._t0.data = _s0;
    }
  }
  set_removeFocused(v) {
    const _b = Boolean(v);
    if (_b !== this._vb3) {
      this._vb3 = _b;
      this.root.classList.toggle("v-removeFocused", _b);
    }
  }
  set_removeLabel(v) {
    const _sa3 = v == null ? null : String(v);
    if (_sa3 !== this._da3) {
      this._da3 = _sa3;
      if (_sa3 === null) this._a3.removeAttribute("aria-label");
      else this._a3.setAttribute("aria-label", _sa3);
    }
  }
  set_removed(v) {
    const _b = Boolean(v);
    if (_b !== this._vb4) {
      this._vb4 = _b;
      this.root.classList.toggle("v-removed", _b);
    }
  }
  set_selectFocused(v) {
    const _b = Boolean(v);
    if (_b !== this._vb2) {
      this._vb2 = _b;
      this.root.classList.toggle("v-selectFocused", _b);
    }
  }
  set_selectLabel(v) {
    const _sa0 = v == null ? null : String(v);
    if (_sa0 !== this._da0) {
      this._da0 = _sa0;
      if (_sa0 === null) this._a0.removeAttribute("aria-label");
      else this._a0.setAttribute("aria-label", _sa0);
    }
  }
  set_selected(v) {
    const _b = Boolean(v);
    if (_b !== this._vb1) {
      this._vb1 = _b;
      this.root.classList.toggle("v-selected", _b);
    }
  }
  set_startSelected(v) {
    const _ba1 = Boolean(v);
    if (_ba1 !== this._da1) {
      this._da1 = _ba1;
      this._a1["checked"] = _ba1;
      if (_ba1) this._a1.setAttribute("checked", "");
      else this._a1.removeAttribute("checked");
    }
  }
  update(next2) {
    if (!next2) return;
    const _sc = next2.$$scopeClassName;
    if (_sc !== void 0 && _sc !== this._sc) {
      if (this._sc) this.root.classList.remove(this._sc);
      this._sc = _sc || "";
      if (this._sc) this.root.classList.add(this._sc);
    }
    if (next2.align !== void 0) {
      const _e = next2.align ?? "center";
      if (_e !== this._ve0) {
        this.root.classList.remove("v-" + this._ve0);
        this._ve0 = _e;
        this.root.classList.add("v-" + _e);
      }
    }
    if (next2.selected !== void 0) {
      const _b = Boolean(next2.selected);
      if (_b !== this._vb1) {
        this._vb1 = _b;
        this.root.classList.toggle("v-selected", _b);
      }
    }
    if (next2.selectFocused !== void 0) {
      const _b = Boolean(next2.selectFocused);
      if (_b !== this._vb2) {
        this._vb2 = _b;
        this.root.classList.toggle("v-selectFocused", _b);
      }
    }
    if (next2.removeFocused !== void 0) {
      const _b = Boolean(next2.removeFocused);
      if (_b !== this._vb3) {
        this._vb3 = _b;
        this.root.classList.toggle("v-removeFocused", _b);
      }
    }
    if (next2.removed !== void 0) {
      const _b = Boolean(next2.removed);
      if (_b !== this._vb4) {
        this._vb4 = _b;
        this.root.classList.toggle("v-removed", _b);
      }
    }
    if (next2.number !== void 0) {
      const _s = next2.number === null ? "1" : String(next2.number);
      if (_s !== this._dt0) {
        this._dt0 = _s;
        this._t0.data = _s;
      }
    }
    if (next2.selectLabel !== void 0) {
      const _s = next2.selectLabel === null ? null : String(next2.selectLabel);
      if (_s !== this._da0) {
        this._da0 = _s;
        if (_s === null) this._a0.removeAttribute("aria-label");
        else this._a0.setAttribute("aria-label", _s);
      }
    }
    if (next2.startSelected !== void 0) {
      const _b = Boolean(next2.startSelected);
      if (_b !== this._da1) {
        this._da1 = _b;
        this._a1["checked"] = _b;
        if (_b) this._a1.setAttribute("checked", "");
        else this._a1.removeAttribute("checked");
      }
    }
    if (next2.note !== void 0) {
      const _s = next2.note === null ? "" : String(next2.note);
      if (_s !== this._da2) {
        this._da2 = _s;
        if (this._a2.value !== _s) this._a2.value = _s;
      }
    }
    if (next2.removeLabel !== void 0) {
      const _s = next2.removeLabel === null ? null : String(next2.removeLabel);
      if (_s !== this._da3) {
        this._da3 = _s;
        if (_s === null) this._a3.removeAttribute("aria-label");
        else this._a3.setAttribute("aria-label", _s);
      }
    }
  }
  destroy() {
    this.root.remove();
  }
};
function createEditablePin(initial, existingRoot, opts) {
  return new _H_EditablePin(initial, existingRoot, opts);
}
createEditablePin.intrinsicHeight = 44;
var _t_FinishButton = tpl('<button class="_pc_FinishButton_button_f5b35cdb_0" type="button">Finish</button>', false);
var _H_FinishButton = class {
  constructor(initial, existingRoot, opts) {
    const root = existingRoot ?? _t_FinishButton();
    this.root = root;
    this.slots = _EMPTY;
    this.nodes = {
      "finish": root
    };
    this.primaryControl = root;
    this._sc = "";
    this.hasExitAnimation = false;
    if (initial) this.update(initial);
  }
  _cls() {
    let c = "_pc_FinishButton_button_f5b35cdb_0";
    if (this._sc) c += " " + this._sc;
    this.root.className = c;
  }
  setVar(cssVar, value) {
    if (value === void 0) this.root.style.removeProperty(cssVar);
    else this.root.style.setProperty(cssVar, String(value));
  }
  update(next2) {
    if (!next2) return;
    let _cd = false;
    const _sc = next2.$$scopeClassName;
    if (_sc !== void 0 && _sc !== this._sc) {
      this._sc = _sc || "";
      _cd = true;
    }
    if (_cd) this._cls();
  }
  destroy() {
    this.root.remove();
  }
};
function createFinishButton(initial, existingRoot, opts) {
  return new _H_FinishButton(initial, existingRoot, opts);
}
createFinishButton.intrinsicHeight = 44;
var _t_InlineNote = tpl('<div class="_pc_InlineNote_div_de01b651_0" aria-label="Feedback note" role="group"><textarea class="_pc_InlineNote_textarea_bc6ea59a_0" aria-label="What should change?" placeholder="Add a comment\u2026" rows="3">Compare opens a blank pane with one source. Could we disable it until I add another?</textarea></div>', false);

// src/pc/surfaces.pc.dom.mjs
var _t_FeedbackComposer = tpl('<div class="_pc_FeedbackComposer_div_ab1fdb75_0" aria-label="Feedback" role="group"><h2 class="_pc_FeedbackComposer_h2_a580ef21_0">Feedback</h2><textarea class="_pc_FeedbackComposer_textarea_6a8c7b2f_0" aria-label="Comment" placeholder="Add a comment\u2026" rows="3">Compare opens a blank pane when I have just one source.</textarea><div class="_pc_FeedbackComposer_div_f7f872c7_0"><!--s:spotItems--><div class="_pc_FeedbackComposer_div_acbd37b1_0" aria-label="Spot 1: Compare button" role="img"><div class="_pc_FeedbackComposer_div_205037ba_0"><svg class="_pc_FeedbackComposer_svg_f706edd4_0" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.2" viewBox="0 0 16 16"><path class="_pc_FeedbackComposer_path_a8540c2e_0" d="M2 3h12v10H2zM8 3v10"></path></svg><span class="_pc_FeedbackComposer_span_4fc99826_0">Compare</span></div><span class="_pc_FeedbackComposer_span_4c126820_0">1</span></div><div class="_pc_FeedbackComposer_div_4e381a64_0" aria-label="Spot 2: Corridor map around the Nicollet stop" role="img"><div class="_pc_CorridorMap_div_55082f3b_0 _pc_inst_eaf1abb7_0 v-thumbnail" aria-label="Map of the proposed Nicollet transit alignment crossing the Mississippi" role="img"></div><span class="_pc_FeedbackComposer_span_753551b0_0">2</span></div><div class="_pc_FeedbackComposer_div_a4e5fde4_0" aria-label="Spot 3: Figure caption, Fig. 01, 1 source" role="img"><div class="_pc_FeedbackComposer_div_f9d3dda4_0"><span class="_pc_FeedbackComposer_span_db458577_0">Fig. 01</span><span class="_pc_FeedbackComposer_span_862b99ee_0">1 source</span></div><span class="_pc_FeedbackComposer_span_06a9fc08_0">3</span></div><!--/s:spotItems--></div><p class="_pc_FeedbackComposer_p_12d3fdc3_0" role="alert"> </p><div class="_pc_FeedbackComposer_div_be870d19_0"><label class="_pc_FeedbackComposer_label_2ef25c67_0"><input class="_pc_FeedbackComposer_input_93fe86d3_0" aria-label="Cancel" name="cancel-feedback" type="checkbox"><span class="_pc_FeedbackComposer_span_19426722_0" aria-hidden="true">Cancel</span></label><label class="_pc_FeedbackComposer_label_ee7d7c6b_0"><input class="_pc_FeedbackComposer_input_bc021404_0" aria-label="Send" name="send-feedback" type="checkbox"><span class="_pc_FeedbackComposer_span_1a2bf2ed_0" aria-hidden="true">Send</span></label></div></div>', false);
var _sg_FeedbackComposer = Object.freeze({ "spotItems": 8 });
var _H_FeedbackComposer = class {
  slotGaps = _sg_FeedbackComposer;
  constructor(initial, existingRoot, opts) {
    const root = existingRoot ?? _t_FeedbackComposer();
    this.root = root;
    const _n0 = root.firstChild;
    const _n1 = _n0.nextSibling;
    const _n2 = _n1.firstChild;
    const _n3 = _n1.nextSibling;
    const _n4 = _n3.firstChild;
    const _n5 = _n4.nextSibling;
    const _n6 = _n5.firstChild;
    const _n7 = _n6.firstChild;
    const _n8 = _n7.firstChild;
    const _n9 = _n7.nextSibling;
    const _n10 = _n6.nextSibling;
    const _n11 = _n5.nextSibling;
    const _n12 = _n11.firstChild;
    const _n13 = _n12.nextSibling;
    const _n14 = _n11.nextSibling;
    const _n15 = _n14.firstChild;
    const _n16 = _n15.firstChild;
    const _n17 = _n16.nextSibling;
    const _n18 = _n15.nextSibling;
    const _n19 = _n14.nextSibling;
    const _n20 = _n3.nextSibling;
    const _n21 = _n20.firstChild;
    const _n22 = _n20.nextSibling;
    const _n23 = _n22.firstChild;
    const _n24 = _n23.firstChild;
    const _n25 = _n24.nextSibling;
    const _n26 = _n23.nextSibling;
    const _n27 = _n26.firstChild;
    const _n28 = _n27.nextSibling;
    const _n29 = _n28.firstChild;
    this._t0 = _n2;
    this._dt0 = "Compare opens a blank pane when I have just one source.";
    this._t1 = _n21;
    this._dt1 = "";
    _n21.data = "";
    this._t2 = _n29;
    this._dt2 = "Send";
    this._a0 = _n27;
    this._da0 = "Send";
    this.slots = {
      "spotItems": createSlot(_n4, _n19, true, true)
    };
    this._sl0 = void 0;
    this._sig = null;
    this._sigWired = null;
    this._sigClean = null;
    this._ie0 = _n1;
    this._ib0 = null;
    this._ie1 = _n24;
    this._ib1 = null;
    this._ie2 = _n27;
    this._ib2 = null;
    this.nodes = {
      "sheet": root,
      "heading": _n0,
      "field": _n1,
      "spots": _n3,
      "compareSpot": _n5,
      "compareCrop": _n6,
      "panesIcon": _n7,
      "panes": _n8,
      "compareText": _n9,
      "comparePin": _n10,
      "mapSpot": _n11,
      "plate": _n12,
      "mapPin": _n13,
      "captionSpot": _n14,
      "captionCrop": _n15,
      "figureText": _n16,
      "sourceText": _n17,
      "captionPin": _n18,
      "errorNote": _n20,
      "footer": _n22,
      "cancel": _n23,
      "cancelInput": _n24,
      "cancelText": _n25,
      "send": _n26,
      "sendInput": _n27,
      "sendText": _n28,
      "commentChanged": _n1,
      "cancelled": _n24,
      "submitted": _n27
    };
    this._vb0 = false;
    this._vb1 = false;
    this._vb2 = false;
    this._vb3 = false;
    this._vb4 = false;
    this._vb5 = false;
    this._sc = "";
    this.hasExitAnimation = false;
    if (initial) this.update(initial);
  }
  setVar(cssVar, value) {
    if (value === void 0) this.root.style.removeProperty(cssVar);
    else this.root.style.setProperty(cssVar, String(value));
  }
  set_blank(v) {
    const _b = Boolean(v);
    if (_b !== this._vb3) {
      this._vb3 = _b;
      this.root.classList.toggle("v-blank", _b);
    }
  }
  set_cancelFocused(v) {
    const _b = Boolean(v);
    if (_b !== this._vb5) {
      this._vb5 = _b;
      this.root.classList.toggle("v-cancelFocused", _b);
    }
  }
  set_comment(v) {
    const _s0 = v == null ? "Compare opens a blank pane when I have just one source." : String(v);
    if (_s0 !== this._dt0) {
      this._dt0 = _s0;
      this._t0.data = _s0;
    }
  }
  set_errorMessage(v) {
    const _s1 = v == null ? "" : String(v);
    if (_s1 !== this._dt1) {
      this._dt1 = _s1;
      this._t1.data = _s1;
    }
  }
  set_hasError(v) {
    const _b = Boolean(v);
    if (_b !== this._vb1) {
      this._vb1 = _b;
      this.root.classList.toggle("v-hasError", _b);
    }
  }
  set_requireComment(v) {
    const _b = Boolean(v);
    if (_b !== this._vb2) {
      this._vb2 = _b;
      this.root.classList.toggle("v-requireComment", _b);
    }
  }
  set_sendFocused(v) {
    const _b = Boolean(v);
    if (_b !== this._vb4) {
      this._vb4 = _b;
      this.root.classList.toggle("v-sendFocused", _b);
    }
  }
  set_spotItems(v) {
    if (v !== this._sl0) {
      this._sl0 = v;
      this.slots["spotItems"].set(v);
    }
  }
  set_strict(v) {
    const _b = Boolean(v);
    if (_b !== this._vb0) {
      this._vb0 = _b;
      this.root.classList.toggle("v-strict", _b);
    }
  }
  set_submitLabel(v) {
    const _s2 = v == null ? "Send" : String(v);
    if (_s2 !== this._dt2) {
      this._dt2 = _s2;
      this._t2.data = _s2;
    }
    const _sa0 = v == null ? null : String(v);
    if (_sa0 !== this._da0) {
      this._da0 = _sa0;
      if (_sa0 === null) this._a0.removeAttribute("aria-label");
      else this._a0.setAttribute("aria-label", _sa0);
    }
  }
  update(next2) {
    if (!next2) return;
    const _sc = next2.$$scopeClassName;
    if (_sc !== void 0 && _sc !== this._sc) {
      if (this._sc) this.root.classList.remove(this._sc);
      this._sc = _sc || "";
      if (this._sc) this.root.classList.add(this._sc);
    }
    if (next2.strict !== void 0) {
      const _b = Boolean(next2.strict);
      if (_b !== this._vb0) {
        this._vb0 = _b;
        this.root.classList.toggle("v-strict", _b);
      }
    }
    if (next2.hasError !== void 0) {
      const _b = Boolean(next2.hasError);
      if (_b !== this._vb1) {
        this._vb1 = _b;
        this.root.classList.toggle("v-hasError", _b);
      }
    }
    if (next2.requireComment !== void 0) {
      const _b = Boolean(next2.requireComment);
      if (_b !== this._vb2) {
        this._vb2 = _b;
        this.root.classList.toggle("v-requireComment", _b);
      }
    }
    if (next2.blank !== void 0) {
      const _b = Boolean(next2.blank);
      if (_b !== this._vb3) {
        this._vb3 = _b;
        this.root.classList.toggle("v-blank", _b);
      }
    }
    if (next2.sendFocused !== void 0) {
      const _b = Boolean(next2.sendFocused);
      if (_b !== this._vb4) {
        this._vb4 = _b;
        this.root.classList.toggle("v-sendFocused", _b);
      }
    }
    if (next2.cancelFocused !== void 0) {
      const _b = Boolean(next2.cancelFocused);
      if (_b !== this._vb5) {
        this._vb5 = _b;
        this.root.classList.toggle("v-cancelFocused", _b);
      }
    }
    if (next2.comment !== void 0) {
      const _s = next2.comment === null ? "Compare opens a blank pane when I have just one source." : String(next2.comment);
      if (_s !== this._dt0) {
        this._dt0 = _s;
        this._t0.data = _s;
      }
    }
    if (next2.errorMessage !== void 0) {
      const _s = next2.errorMessage === null ? "" : String(next2.errorMessage);
      if (_s !== this._dt1) {
        this._dt1 = _s;
        this._t1.data = _s;
      }
    }
    if (next2.submitLabel !== void 0) {
      const _s = next2.submitLabel === null ? "Send" : String(next2.submitLabel);
      if (_s !== this._dt2) {
        this._dt2 = _s;
        this._t2.data = _s;
      }
    }
    if (next2.submitLabel !== void 0) {
      const _s = next2.submitLabel === null ? null : String(next2.submitLabel);
      if (_s !== this._da0) {
        this._da0 = _s;
        if (_s === null) this._a0.removeAttribute("aria-label");
        else this._a0.setAttribute("aria-label", _s);
      }
    }
    if (next2.spotItems !== void 0 || Object.prototype.hasOwnProperty.call(next2, "spotItems")) {
      const _v = next2.spotItems;
      if (_v !== this._sl0) {
        this._sl0 = _v;
        this.slots["spotItems"].set(_v);
      }
    }
  }
  _emitSig(name, payload) {
    const _s = this._sig?.get(name);
    if (_s) for (const _f of _s) _f(payload);
  }
  onSignal(name, fn) {
    if (!this._sig) this._sig = /* @__PURE__ */ new Map();
    let _s = this._sig.get(name);
    if (!_s) {
      _s = /* @__PURE__ */ new Set();
      this._sig.set(name, _s);
    }
    _s.add(fn);
    if (!this._sigWired) this._sigWired = /* @__PURE__ */ new Set();
    if (!this._sigClean) this._sigClean = [];
    if (name === "commentChanged" && !this._ib0 && this._ie0) {
      this._ib0 = bindInput(this._ie0, { onInput: (v) => this._emitSig("commentChanged", { "value": v }) });
      this._sigClean.push(() => {
        if (this._ib0) {
          this._ib0.destroy();
          this._ib0 = null;
        }
      });
    }
    if (name === "cancelled" && !this._ib1 && this._ie1) {
      this._ib1 = bindInput(this._ie1, { onChange: (v) => this._emitSig("cancelled", { "value": v }) });
      this._sigClean.push(() => {
        if (this._ib1) {
          this._ib1.destroy();
          this._ib1 = null;
        }
      });
    }
    if (name === "submitted" && !this._ib2 && this._ie2) {
      this._ib2 = bindInput(this._ie2, { onChange: (v) => this._emitSig("submitted", { "value": v }) });
      this._sigClean.push(() => {
        if (this._ib2) {
          this._ib2.destroy();
          this._ib2 = null;
        }
      });
    }
    return () => {
      _s.delete(fn);
    };
  }
  setSignalDisabled(name, disabled) {
    if (name === "commentChanged") setControlDisabled(this._ie0, disabled);
    if (name === "cancelled") setControlDisabled(this._ie1, disabled);
    if (name === "submitted") setControlDisabled(this._ie2, disabled);
  }
  destroy() {
    if (this._sigClean) {
      for (let i = 0; i < this._sigClean.length; i++) this._sigClean[i]();
      this._sigClean.length = 0;
    }
    if (this._sig) this._sig.clear();
    if (this._sigWired) this._sigWired.clear();
    this.slots["spotItems"].destroy();
    this.root.remove();
  }
};
function createFeedbackComposer(initial, existingRoot, opts) {
  return new _H_FeedbackComposer(initial, existingRoot, opts);
}
createFeedbackComposer.slotGaps = _sg_FeedbackComposer;

// src/pc/runtime.pc.dom.mjs
var _EMPTY2 = Object.freeze({});
var _t_OverlayRoot = tpl('<div class="_pc_OverlayRoot_div_93d79a05_0"><!--s:capture--><!--/s:capture--><!--s:cue--><!--/s:cue--><!--s:corner--><!--/s:corner--><!--s:composer--><!--/s:composer--></div>', false);
var _H_OverlayRoot = class {
  constructor(initial, existingRoot, opts) {
    const root = existingRoot ?? _t_OverlayRoot();
    this.root = root;
    const _n0 = root.firstChild;
    const _n1 = _n0.nextSibling;
    const _n2 = _n1.nextSibling;
    const _n3 = _n2.nextSibling;
    const _n4 = _n3.nextSibling;
    const _n5 = _n4.nextSibling;
    const _n6 = _n5.nextSibling;
    const _n7 = _n6.nextSibling;
    this.slots = {
      "capture": createSlot(_n0, _n1, false, false),
      "cue": createSlot(_n2, _n3, false, false),
      "corner": createSlot(_n4, _n5, false, false),
      "composer": createSlot(_n6, _n7, false, false)
    };
    this._sl0 = void 0;
    this._sl1 = void 0;
    this._sl2 = void 0;
    this._sl3 = void 0;
    this.nodes = {
      "root": root
    };
    this._sc = "";
    this.hasExitAnimation = false;
    if (initial) this.update(initial);
  }
  _cls() {
    let c = "_pc_OverlayRoot_div_93d79a05_0";
    if (this._sc) c += " " + this._sc;
    this.root.className = c;
  }
  setVar(cssVar, value) {
    if (value === void 0) this.root.style.removeProperty(cssVar);
    else this.root.style.setProperty(cssVar, String(value));
  }
  set_capture(v) {
    if (v !== this._sl0) {
      this._sl0 = v;
      this.slots["capture"].set(v);
    }
  }
  set_composer(v) {
    if (v !== this._sl3) {
      this._sl3 = v;
      this.slots["composer"].set(v);
    }
  }
  set_corner(v) {
    if (v !== this._sl2) {
      this._sl2 = v;
      this.slots["corner"].set(v);
    }
  }
  set_cue(v) {
    if (v !== this._sl1) {
      this._sl1 = v;
      this.slots["cue"].set(v);
    }
  }
  update(next2) {
    if (!next2) return;
    let _cd = false;
    const _sc = next2.$$scopeClassName;
    if (_sc !== void 0 && _sc !== this._sc) {
      this._sc = _sc || "";
      _cd = true;
    }
    if (_cd) this._cls();
    if (next2.capture !== void 0 || Object.prototype.hasOwnProperty.call(next2, "capture")) {
      const _v = next2.capture;
      if (_v !== this._sl0) {
        this._sl0 = _v;
        this.slots["capture"].set(_v);
      }
    }
    if (next2.cue !== void 0 || Object.prototype.hasOwnProperty.call(next2, "cue")) {
      const _v = next2.cue;
      if (_v !== this._sl1) {
        this._sl1 = _v;
        this.slots["cue"].set(_v);
      }
    }
    if (next2.corner !== void 0 || Object.prototype.hasOwnProperty.call(next2, "corner")) {
      const _v = next2.corner;
      if (_v !== this._sl2) {
        this._sl2 = _v;
        this.slots["corner"].set(_v);
      }
    }
    if (next2.composer !== void 0 || Object.prototype.hasOwnProperty.call(next2, "composer")) {
      const _v = next2.composer;
      if (_v !== this._sl3) {
        this._sl3 = _v;
        this.slots["composer"].set(_v);
      }
    }
  }
  destroy() {
    this.slots["capture"].destroy();
    this.slots["cue"].destroy();
    this.slots["corner"].destroy();
    this.slots["composer"].destroy();
    this.root.remove();
  }
};
function createOverlayRoot(initial, existingRoot, opts) {
  return new _H_OverlayRoot(initial, existingRoot, opts);
}
var _t_CaptureShield = tpl('<div class="_pc_CaptureShield_div_5257911f_0"></div>', false);
var _H_CaptureShield = class {
  constructor(initial, existingRoot, opts) {
    const root = existingRoot ?? _t_CaptureShield();
    this.root = root;
    this.slots = _EMPTY2;
    this.nodes = {
      "shield": root
    };
    this._sc = "";
    this.hasExitAnimation = false;
    if (initial) this.update(initial);
  }
  _cls() {
    let c = "_pc_CaptureShield_div_5257911f_0";
    if (this._sc) c += " " + this._sc;
    this.root.className = c;
  }
  setVar(cssVar, value) {
    if (value === void 0) this.root.style.removeProperty(cssVar);
    else this.root.style.setProperty(cssVar, String(value));
  }
  update(next2) {
    if (!next2) return;
    let _cd = false;
    const _sc = next2.$$scopeClassName;
    if (_sc !== void 0 && _sc !== this._sc) {
      this._sc = _sc || "";
      _cd = true;
    }
    if (_cd) this._cls();
  }
  destroy() {
    this.root.remove();
  }
};
function createCaptureShield(initial, existingRoot, opts) {
  return new _H_CaptureShield(initial, existingRoot, opts);
}
var _t_HoverHighlight = tpl('<div class="_pc_HoverHighlight_div_2e5e781c_0" aria-hidden="true"></div>', false);
var _H_HoverHighlight = class {
  constructor(initial, existingRoot, opts) {
    const root = existingRoot ?? _t_HoverHighlight();
    this.root = root;
    this.slots = _EMPTY2;
    this.nodes = {
      "box": root
    };
    this._sc = "";
    this.hasExitAnimation = false;
    if (initial) this.update(initial);
  }
  _cls() {
    let c = "_pc_HoverHighlight_div_2e5e781c_0";
    if (this._sc) c += " " + this._sc;
    this.root.className = c;
  }
  setVar(cssVar, value) {
    if (value === void 0) this.root.style.removeProperty(cssVar);
    else this.root.style.setProperty(cssVar, String(value));
  }
  update(next2) {
    if (!next2) return;
    let _cd = false;
    const _sc = next2.$$scopeClassName;
    if (_sc !== void 0 && _sc !== this._sc) {
      this._sc = _sc || "";
      _cd = true;
    }
    if (_cd) this._cls();
  }
  destroy() {
    this.root.remove();
  }
};
function createHoverHighlight(initial, existingRoot, opts) {
  return new _H_HoverHighlight(initial, existingRoot, opts);
}
var _t_DoodleLayer = tpl('<svg class="_pc_DoodleLayer_svg_b0e99e58_0" aria-hidden="true"></svg>', true);
var _H_DoodleLayer = class {
  constructor(initial, existingRoot, opts) {
    const root = existingRoot ?? _t_DoodleLayer();
    this.root = root;
    this.slots = _EMPTY2;
    this.nodes = {
      "canvas": root
    };
    this._sc = "";
    this.hasExitAnimation = false;
    if (initial) this.update(initial);
  }
  setVar(cssVar, value) {
    if (value === void 0) this.root.style.removeProperty(cssVar);
    else this.root.style.setProperty(cssVar, String(value));
  }
  update(next2) {
    if (!next2) return;
    const _sc = next2.$$scopeClassName;
    if (_sc !== void 0 && _sc !== this._sc) {
      if (this._sc) this.root.classList.remove(this._sc);
      this._sc = _sc || "";
      if (this._sc) this.root.classList.add(this._sc);
    }
  }
  destroy() {
    this.root.remove();
  }
};
function createDoodleLayer(initial, existingRoot, opts) {
  return new _H_DoodleLayer(initial, existingRoot, opts);
}
var _t_RedactionBox = tpl('<div class="_pc_RedactionBox_div_12ff73df_0" aria-hidden="true"></div>', false);
var _H_RedactionBox = class {
  constructor(initial, existingRoot, opts) {
    const root = existingRoot ?? _t_RedactionBox();
    this.root = root;
    this.slots = _EMPTY2;
    this.nodes = {
      "mask": root
    };
    this._sc = "";
    this.hasExitAnimation = false;
    if (initial) this.update(initial);
  }
  _cls() {
    let c = "_pc_RedactionBox_div_12ff73df_0";
    if (this._sc) c += " " + this._sc;
    this.root.className = c;
  }
  setVar(cssVar, value) {
    if (value === void 0) this.root.style.removeProperty(cssVar);
    else this.root.style.setProperty(cssVar, String(value));
  }
  update(next2) {
    if (!next2) return;
    let _cd = false;
    const _sc = next2.$$scopeClassName;
    if (_sc !== void 0 && _sc !== this._sc) {
      this._sc = _sc || "";
      _cd = true;
    }
    if (_cd) this._cls();
  }
  destroy() {
    this.root.remove();
  }
};
function createRedactionBox(initial, existingRoot, opts) {
  return new _H_RedactionBox(initial, existingRoot, opts);
}
var _t_CornerDock = tpl('<div class="_pc_CornerDock_div_edd97e14_0"><!--s:content--><!--/s:content--></div>', false);
var _H_CornerDock = class {
  constructor(initial, existingRoot, opts) {
    const root = existingRoot ?? _t_CornerDock();
    this.root = root;
    const _n0 = root.firstChild;
    const _n1 = _n0.nextSibling;
    this.slots = {
      "content": createSlot(_n0, _n1, false, true)
    };
    this._sl0 = void 0;
    this.nodes = {
      "dock": root
    };
    this._sc = "";
    this.hasExitAnimation = false;
    if (initial) this.update(initial);
  }
  _cls() {
    let c = "_pc_CornerDock_div_edd97e14_0";
    if (this._sc) c += " " + this._sc;
    this.root.className = c;
  }
  setVar(cssVar, value) {
    if (value === void 0) this.root.style.removeProperty(cssVar);
    else this.root.style.setProperty(cssVar, String(value));
  }
  set_content(v) {
    if (v !== this._sl0) {
      this._sl0 = v;
      this.slots["content"].set(v);
    }
  }
  update(next2) {
    if (!next2) return;
    let _cd = false;
    const _sc = next2.$$scopeClassName;
    if (_sc !== void 0 && _sc !== this._sc) {
      this._sc = _sc || "";
      _cd = true;
    }
    if (_cd) this._cls();
    if (next2.content !== void 0 || Object.prototype.hasOwnProperty.call(next2, "content")) {
      const _v = next2.content;
      if (_v !== this._sl0) {
        this._sl0 = _v;
        this.slots["content"].set(_v);
      }
    }
  }
  destroy() {
    this.slots["content"].destroy();
    this.root.remove();
  }
};
function createCornerDock(initial, existingRoot, opts) {
  return new _H_CornerDock(initial, existingRoot, opts);
}
var _t_CueDock = tpl('<div class="_pc_CueDock_div_dfa59196_0"><!--s:content--><!--/s:content--></div>', false);
var _H_CueDock = class {
  constructor(initial, existingRoot, opts) {
    const root = existingRoot ?? _t_CueDock();
    this.root = root;
    const _n0 = root.firstChild;
    const _n1 = _n0.nextSibling;
    this.slots = {
      "content": createSlot(_n0, _n1, false, true)
    };
    this._sl0 = void 0;
    this.nodes = {
      "dock": root
    };
    this._sc = "";
    this.hasExitAnimation = false;
    if (initial) this.update(initial);
  }
  _cls() {
    let c = "_pc_CueDock_div_dfa59196_0";
    if (this._sc) c += " " + this._sc;
    this.root.className = c;
  }
  setVar(cssVar, value) {
    if (value === void 0) this.root.style.removeProperty(cssVar);
    else this.root.style.setProperty(cssVar, String(value));
  }
  set_content(v) {
    if (v !== this._sl0) {
      this._sl0 = v;
      this.slots["content"].set(v);
    }
  }
  update(next2) {
    if (!next2) return;
    let _cd = false;
    const _sc = next2.$$scopeClassName;
    if (_sc !== void 0 && _sc !== this._sc) {
      this._sc = _sc || "";
      _cd = true;
    }
    if (_cd) this._cls();
    if (next2.content !== void 0 || Object.prototype.hasOwnProperty.call(next2, "content")) {
      const _v = next2.content;
      if (_v !== this._sl0) {
        this._sl0 = _v;
        this.slots["content"].set(_v);
      }
    }
  }
  destroy() {
    this.slots["content"].destroy();
    this.root.remove();
  }
};
function createCueDock(initial, existingRoot, opts) {
  return new _H_CueDock(initial, existingRoot, opts);
}
var _t_PinDock = tpl('<div class="_pc_PinDock_div_a450fa02_0"><!--s:content--><!--/s:content--></div>', false);
var _t_NoteDock = tpl('<div class="_pc_NoteDock_div_03353635_0"><!--s:content--><!--/s:content--></div>', false);
var _t_ComposerScrim = tpl('<div class="_pc_ComposerScrim_div_40f922e9_0"><div class="_pc_ComposerScrim_div_d979b915_0"><!--s:content--><!--/s:content--></div></div>', false);
var _H_ComposerScrim = class {
  constructor(initial, existingRoot, opts) {
    const root = existingRoot ?? _t_ComposerScrim();
    this.root = root;
    const _n0 = root.firstChild;
    const _n1 = _n0.firstChild;
    const _n2 = _n1.nextSibling;
    this.slots = {
      "content": createSlot(_n1, _n2, false, true)
    };
    this._sl0 = void 0;
    this.nodes = {
      "scrim": root,
      "sheetSpot": _n0
    };
    this._sc = "";
    this.hasExitAnimation = false;
    if (initial) this.update(initial);
  }
  _cls() {
    let c = "_pc_ComposerScrim_div_40f922e9_0";
    if (this._sc) c += " " + this._sc;
    this.root.className = c;
  }
  setVar(cssVar, value) {
    if (value === void 0) this.root.style.removeProperty(cssVar);
    else this.root.style.setProperty(cssVar, String(value));
  }
  set_content(v) {
    if (v !== this._sl0) {
      this._sl0 = v;
      this.slots["content"].set(v);
    }
  }
  update(next2) {
    if (!next2) return;
    let _cd = false;
    const _sc = next2.$$scopeClassName;
    if (_sc !== void 0 && _sc !== this._sc) {
      this._sc = _sc || "";
      _cd = true;
    }
    if (_cd) this._cls();
    if (next2.content !== void 0 || Object.prototype.hasOwnProperty.call(next2, "content")) {
      const _v = next2.content;
      if (_v !== this._sl0) {
        this._sl0 = _v;
        this.slots["content"].set(_v);
      }
    }
  }
  destroy() {
    this.slots["content"].destroy();
    this.root.remove();
  }
};
function createComposerScrim(initial, existingRoot, opts) {
  return new _H_ComposerScrim(initial, existingRoot, opts);
}
var _t_SpotThumb = tpl('<div class="_pc_SpotThumb_div_28a2ca7d_0" aria-label="Spot" role="img"><div class="_pc_SpotThumb_div_66728ba5_0"><span class="_pc_SpotThumb_span_1c9dbb8b_0">Spot</span><span class="_pc_SpotThumb_span_5ffe1e56_0"> </span></div><span class="_pc_SpotThumb_span_d032686b_0">1</span></div>', false);
var _H_SpotThumb = class {
  constructor(initial, existingRoot, opts) {
    const root = existingRoot ?? _t_SpotThumb();
    this.root = root;
    const _n0 = root.firstChild;
    const _n1 = _n0.firstChild;
    const _n2 = _n1.firstChild;
    const _n3 = _n1.nextSibling;
    const _n4 = _n3.firstChild;
    const _n5 = _n0.nextSibling;
    const _n6 = _n5.firstChild;
    this._t0 = _n2;
    this._dt0 = "Spot";
    this._t1 = _n4;
    this._dt1 = "";
    _n4.data = "";
    this._t2 = _n6;
    this._dt2 = "1";
    this._a0 = root;
    this._da0 = "Spot";
    this.slots = _EMPTY2;
    this.nodes = {
      "tile": root,
      "crop": _n0,
      "primary": _n1,
      "meta": _n3,
      "pin": _n5
    };
    this._sc = "";
    this.hasExitAnimation = false;
    if (initial) this.update(initial);
  }
  _cls() {
    let c = "_pc_SpotThumb_div_28a2ca7d_0";
    if (this._sc) c += " " + this._sc;
    this.root.className = c;
  }
  setVar(cssVar, value) {
    if (value === void 0) this.root.style.removeProperty(cssVar);
    else this.root.style.setProperty(cssVar, String(value));
  }
  set_detail(v) {
    const _s1 = v == null ? "" : String(v);
    if (_s1 !== this._dt1) {
      this._dt1 = _s1;
      this._t1.data = _s1;
    }
  }
  set_label(v) {
    const _s0 = v == null ? "Spot" : String(v);
    if (_s0 !== this._dt0) {
      this._dt0 = _s0;
      this._t0.data = _s0;
    }
    const _sa0 = v == null ? null : String(v);
    if (_sa0 !== this._da0) {
      this._da0 = _sa0;
      if (_sa0 === null) this._a0.removeAttribute("aria-label");
      else this._a0.setAttribute("aria-label", _sa0);
    }
  }
  set_number(v) {
    const _s2 = v == null ? "1" : String(v);
    if (_s2 !== this._dt2) {
      this._dt2 = _s2;
      this._t2.data = _s2;
    }
  }
  update(next2) {
    if (!next2) return;
    let _cd = false;
    const _sc = next2.$$scopeClassName;
    if (_sc !== void 0 && _sc !== this._sc) {
      this._sc = _sc || "";
      _cd = true;
    }
    if (_cd) this._cls();
    if (next2.label !== void 0) {
      const _s = next2.label === null ? "Spot" : String(next2.label);
      if (_s !== this._dt0) {
        this._dt0 = _s;
        this._t0.data = _s;
      }
    }
    if (next2.detail !== void 0) {
      const _s = next2.detail === null ? "" : String(next2.detail);
      if (_s !== this._dt1) {
        this._dt1 = _s;
        this._t1.data = _s;
      }
    }
    if (next2.number !== void 0) {
      const _s = next2.number === null ? "1" : String(next2.number);
      if (_s !== this._dt2) {
        this._dt2 = _s;
        this._t2.data = _s;
      }
    }
    if (next2.label !== void 0) {
      const _s = next2.label === null ? null : String(next2.label);
      if (_s !== this._da0) {
        this._da0 = _s;
        if (_s === null) this._a0.removeAttribute("aria-label");
        else this._a0.setAttribute("aria-label", _s);
      }
    }
  }
  destroy() {
    this.root.remove();
  }
};
function createSpotThumb(initial, existingRoot, opts) {
  return new _H_SpotThumb(initial, existingRoot, opts);
}
createSpotThumb.intrinsicHeight = 80;
var _t_DemoPageShell = tpl('<div class="_pc_DemoPageShell_div_6210fff3_0"><div class="_pc_DemoPageShell_div_00681c79_0"><!--s:content--><!--/s:content--></div></div>', false);

// src/consent.js
function clamp01(v) {
  return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
}
function normBp(v) {
  return Math.round(clamp01(v) * 1e4);
}
function truncateCodePoints(str, maxLen) {
  const s = String(str ?? "");
  const cps = Array.from(s);
  return cps.length > maxLen ? cps.slice(0, maxLen).join("") : s;
}
function buildCanonicalConsentTuple(capture, targetRepo, destinationVisibility, privacyMode) {
  const targets = (capture.targets || []).map((t) => [
    t.pc_id || "",
    t.inst_id || "",
    t.src_hint || "",
    t.layer_id || "",
    t.selector || "",
    t.label || "",
    t.text_preview || "",
    t.breadcrumbs || [],
    [normBp(t.rect.x), normBp(t.rect.y), normBp(t.rect.width), normBp(t.rect.height)]
  ]);
  const marks = (capture.marks || []).map((m) => {
    if (m.kind === "doodle") {
      return ["doodle", (m.points || []).map((p) => [normBp(p[0]), normBp(p[1])])];
    }
    if (m.kind === "arrow") {
      return ["arrow", [normBp(m.from[0]), normBp(m.from[1])], [normBp(m.to[0]), normBp(m.to[1])]];
    }
    if (m.kind === "pin") {
      return ["pin", m.pin_number, normBp(m.x), normBp(m.y), m.text];
    }
    return [
      "solid_redact",
      [normBp(m.rect.x), normBp(m.rect.y), normBp(m.rect.width), normBp(m.rect.height)]
    ];
  });
  return [
    2,
    capture.note,
    targetRepo,
    destinationVisibility,
    privacyMode,
    capture.context.app,
    capture.context.commit || "",
    capture.context.version || "",
    capture.context.env || "",
    capture.context.route || "",
    capture.context.recent_errors || [],
    capture.screenshots?.annotated_blob_id || "",
    capture.screenshots?.clean_blob_id || "",
    targets,
    marks
  ];
}
async function canonicalConsentSha256(capture, targetRepo, destinationVisibility, privacyMode) {
  const canonical = buildCanonicalConsentTuple(capture, targetRepo, destinationVisibility, privacyMode);
  const bytes = new TextEncoder().encode(JSON.stringify(canonical));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// src/machine/overlay.gen.ts
var OverlaySpec = {
  name: "overlay",
  inFacts: ["openClicked", "exitClicked", "privacyChanged", "spotTapped", "commentEdited", "cancelClicked", "submitClicked"],
  machines: [
    {
      name: "flow",
      eachKey: null,
      initialState: "idle",
      dataDefaults: () => ({
        strict: false,
        devMode: true,
        draftSeq: 0,
        submittedCount: 0,
        lastError: ""
      }),
      rootTransitions: [],
      states: {
        "idle": {
          path: "idle",
          parent: null,
          initialChild: null,
          ownFields: [],
          defaults: () => ({}),
          onEnterHooks: [],
          onEnterPub: [],
          onExitPub: [],
          timers: [],
          transitions: [
            { events: ["privacyChanged"], targets: ["stay"], emitPubs: [], autoBind: { target: "stay", args: [] }, set: [{ field: "strict", target: "data", kind: "ev", source: "strict" }] },
            { events: ["openClicked"], targets: ["tapping", "composing"], emitPubs: [] }
          ]
        },
        "tapping": {
          path: "tapping",
          parent: null,
          initialChild: null,
          ownFields: [],
          defaults: () => ({}),
          onEnterHooks: [],
          onEnterPub: [],
          onExitPub: [],
          timers: [],
          transitions: [
            { events: ["privacyChanged"], targets: ["stay"], emitPubs: [], autoBind: { target: "stay", args: [] }, set: [{ field: "strict", target: "data", kind: "ev", source: "strict" }] },
            { events: ["exitClicked"], targets: ["idle"], emitPubs: [], autoBind: { target: "idle", args: [] }, set: [{ field: "lastError", target: "data", kind: "lit", value: () => "" }] },
            { events: ["spotTapped"], targets: ["composing"], emitPubs: [], autoBind: { target: "composing", args: [] } }
          ]
        },
        "composing": {
          path: "composing",
          parent: null,
          initialChild: null,
          ownFields: ["draftSeq", "spot", "comment"],
          defaults: () => ({
            draftSeq: 0,
            spot: null,
            comment: ""
          }),
          onEnterHooks: [],
          onEnterPub: [],
          onExitPub: [],
          timers: [],
          transitions: [
            { events: ["privacyChanged"], targets: ["stay"], emitPubs: [], autoBind: { target: "stay", args: [] }, set: [{ field: "strict", target: "data", kind: "ev", source: "strict" }] },
            { events: ["commentEdited"], targets: ["composing"], emitPubs: [] },
            { events: ["cancelClicked"], targets: ["idle"], emitPubs: [], autoBind: { target: "idle", args: [] }, set: [{ field: "lastError", target: "data", kind: "lit", value: () => "" }] },
            { events: ["exitClicked"], targets: ["idle"], emitPubs: [], autoBind: { target: "idle", args: [] }, set: [{ field: "lastError", target: "data", kind: "lit", value: () => "" }] },
            { events: ["submitClicked"], targets: ["submitting"], emitPubs: [], guard: { view: "ui", field: "canSubmit" } }
          ]
        },
        "submitting": {
          path: "submitting",
          parent: null,
          initialChild: null,
          ownFields: ["draftSeq", "spot", "comment"],
          defaults: () => ({
            draftSeq: 0,
            spot: null,
            comment: ""
          }),
          onEnterHooks: [],
          onEnterPub: [],
          onExitPub: [],
          timers: [],
          transitions: [
            { events: ["sendFeedback.ok"], targets: ["confirming"], emitPubs: [{ target: "confirming", fact: "submissionSucceeded", args: ["caseId"] }], autoBind: { target: "confirming", args: [] } },
            { events: ["sendFeedback.fail"], targets: ["composing"], emitPubs: [] }
          ]
        },
        "confirming": {
          path: "confirming",
          parent: null,
          initialChild: null,
          ownFields: [],
          defaults: () => ({}),
          onEnterHooks: [],
          onEnterPub: [],
          onExitPub: [],
          timers: [{ key: "after:3s", delay: { kind: "fixed", ms: 3e3 }, targets: ["idle"], autoBind: { target: "idle", args: [] } }],
          transitions: [
            { events: ["privacyChanged"], targets: ["stay"], emitPubs: [], autoBind: { target: "stay", args: [] }, set: [{ field: "strict", target: "data", kind: "ev", source: "strict" }] },
            { events: ["openClicked"], targets: ["tapping", "composing"], emitPubs: [] }
          ]
        }
      },
      properties: ["exitClicked always returns to idle", "empty comment never enters submitting", "submitting ok exits feedback mode and increments submittedCount", "active draft always carries positive draftSeq"]
    }
  ],
  effects: [
    { name: "sendFeedback", inMachine: "flow", inState: "submitting", concurrency: { kind: "leading" }, deadlineMs: 15e3, uses: ["host"], triggers: ["enter:flow.submitting"], okFields: ["caseId"], failFields: ["message"], emits: [] }
  ],
  resources: [],
  views: [
    { name: "ui", isPub: true, reads: [{ kind: "local", machine: "flow", state: null }] }
  ],
  schemas: {
    inFacts: {
      "openClicked": {},
      "exitClicked": {},
      "privacyChanged": { strict: { kind: "bool" } },
      "spotTapped": { spot: { kind: "struct", name: "SpotInfo", fields: { label: { kind: "string" }, detail: { kind: "string" }, pcId: { kind: "string" }, srcHint: { kind: "string" }, selector: { kind: "string" }, x: { kind: "number" }, y: { kind: "number" }, width: { kind: "number" }, height: { kind: "number" } } } },
      "commentEdited": { value: { kind: "string" } },
      "cancelClicked": {},
      "submitClicked": {}
    },
    crossFacts: {},
    effects: {
      "sendFeedback": { ok: { caseId: { kind: "string" } }, fail: { message: { kind: "string" } }, emits: {} }
    },
    resources: {},
    data: {
      "flow": { strict: { kind: "bool" }, devMode: { kind: "bool" }, draftSeq: { kind: "number" }, submittedCount: { kind: "number" }, lastError: { kind: "string" } }
    },
    states: {
      "flow": {
        "idle": {},
        "tapping": {},
        "composing": { draftSeq: { kind: "number" }, spot: { kind: "optional", inner: { kind: "struct", name: "SpotInfo", fields: { label: { kind: "string" }, detail: { kind: "string" }, pcId: { kind: "string" }, srcHint: { kind: "string" }, selector: { kind: "string" }, x: { kind: "number" }, y: { kind: "number" }, width: { kind: "number" }, height: { kind: "number" } } } }, comment: { kind: "string" } },
        "submitting": { draftSeq: { kind: "number" }, spot: { kind: "optional", inner: { kind: "struct", name: "SpotInfo", fields: { label: { kind: "string" }, detail: { kind: "string" }, pcId: { kind: "string" }, srcHint: { kind: "string" }, selector: { kind: "string" }, x: { kind: "number" }, y: { kind: "number" }, width: { kind: "number" }, height: { kind: "number" } } } }, comment: { kind: "string" } },
        "confirming": {}
      }
    }
  }
};
function defineOverlayPure(impl) {
  return impl;
}
function defineOverlayIo(impl) {
  return impl;
}
function createOverlayContext(opts) {
  const rt = createContextRuntime(OverlaySpec, {
    pure: opts.pure,
    io: opts.io,
    ports: opts.ports,
    initialData: opts.initialData,
    group: opts.group,
    clock: opts.clock,
    instanceKey: opts.instanceKey,
    enforceProperties: opts.enforceProperties,
    onEvent: opts.onEvent ? (ev, st, meta) => opts.onEvent(ev, st, meta) : void 0
  });
  const inApi = Object.freeze({
    openClicked: () => rt.dispatch("openClicked"),
    exitClicked: () => rt.dispatch("exitClicked"),
    privacyChanged: (payload) => rt.dispatch("privacyChanged", { ...payload }),
    spotTapped: (payload) => rt.dispatch("spotTapped", { ...payload }),
    commentEdited: (payload) => rt.dispatch("commentEdited", { ...payload }),
    cancelClicked: () => rt.dispatch("cancelClicked"),
    submitClicked: () => rt.dispatch("submitClicked")
  });
  const viewsApi = Object.freeze({
    ui: () => rt.evalView("ui")
  });
  return {
    getSnapshot: () => rt.getSnapshot(),
    subscribe: (listener) => rt.subscribe(listener),
    subscribeView: (viewName, listener) => rt.subscribeView(viewName, listener),
    in: inApi,
    canAccept: (event, key) => rt.canAccept(event, key),
    getStateEpoch: () => rt.getStateEpoch(),
    getCommitRevision: () => rt.getCommitRevision(),
    getLastStep: () => rt.getLastStep(),
    get instanceKey() {
      return rt.instanceKey;
    },
    get mountGeneration() {
      return rt.mountGeneration;
    },
    views: viewsApi,
    inspect: () => rt.inspect(),
    dispose: () => rt.dispose()
  };
}

// src/machine/overlay.pure.ts
function cueMessageFor(state, data) {
  if (state.state === "confirming") {
    return data.devMode ? "Edit sent" : "Thanks for the feedback! We\u2019ll get to this shortly.";
  }
  return "Tap anything to leave feedback.";
}
var overlayPure = defineOverlayPure({
  flow: {
    idle: {
      openClicked(_state, _ev, next2, data) {
        data.lastError = "";
        if (data.strict) {
          data.draftSeq += 1;
          return next2.composing({ draftSeq: data.draftSeq, spot: null, comment: "" });
        }
        return next2.tapping();
      }
    },
    tapping: {
      spotTapped(_state, ev, next2, data) {
        data.lastError = "";
        data.draftSeq += 1;
        return next2.composing({
          draftSeq: data.draftSeq,
          spot: data.strict ? null : ev.spot,
          comment: ""
        });
      }
    },
    composing: {
      commentEdited(state, ev, next2, data) {
        data.lastError = "";
        const nextSeq = ev.value !== state.comment ? (data.draftSeq += 1, data.draftSeq) : state.draftSeq;
        return next2.composing({
          draftSeq: nextSeq,
          spot: state.spot,
          comment: ev.value
        });
      },
      submitClicked(state, _ev, next2, data) {
        data.lastError = "";
        return next2.submitting({
          draftSeq: state.draftSeq,
          spot: state.spot,
          comment: state.comment
        });
      }
    },
    submitting: {
      "sendFeedback.ok"(_state, _ev, next2, data) {
        data.submittedCount += 1;
        data.lastError = "";
        return next2.confirming();
      },
      "sendFeedback.fail"(state, ev, next2, data) {
        data.lastError = ev.message;
        return next2.composing({
          draftSeq: state.draftSeq,
          spot: state.spot,
          comment: state.comment
        });
      }
    },
    confirming: {
      openClicked(_state, _ev, next2, data) {
        data.lastError = "";
        if (data.strict) {
          data.draftSeq += 1;
          return next2.composing({ draftSeq: data.draftSeq, spot: null, comment: "" });
        }
        return next2.tapping();
      }
    },
    properties: {
      "exitClicked always returns to idle"(_before, after, ev) {
        if (ev.type !== "exitClicked") return true;
        return after.flow.state === "idle";
      },
      "empty comment never enters submitting"(_before, after, _ev) {
        if (after.flow.state !== "submitting") return true;
        return after.flow.comment.trim().length > 0;
      },
      "submitting ok exits feedback mode and increments submittedCount"(before, after, ev) {
        if (ev.type !== "sendFeedback.ok") return true;
        return after.flow.state === "confirming" && after.flowData.submittedCount === before.flowData.submittedCount + 1;
      },
      "active draft always carries positive draftSeq"(_before, after, _ev) {
        if (after.flow.state === "composing" || after.flow.state === "submitting") {
          return after.flow.draftSeq > 0;
        }
        return true;
      }
    }
  },
  views: {
    ui(state, data) {
      const isIdle = state.state === "idle";
      const isTapping = state.state === "tapping";
      const isSubmitting = state.state === "submitting";
      const isComposing = state.state === "composing" || isSubmitting;
      const isConfirming = state.state === "confirming";
      const comment = state.state === "composing" || state.state === "submitting" ? state.comment : "";
      const canSubmit = state.state === "composing" && comment.trim().length > 0;
      const hasError = isComposing && data.lastError.length > 0;
      return {
        isIdle,
        isTapping,
        isComposing,
        isSubmitting,
        isConfirming,
        showCue: isTapping || isConfirming,
        cueMessage: cueMessageFor(state, data),
        closableCue: isTapping,
        confirmationCue: isConfirming,
        comment,
        submitLabel: isSubmitting ? "Sending\u2026" : "Send",
        hideSpots: true,
        requireComment: true,
        canSubmit,
        hasError,
        errorMessage: data.lastError,
        submittedCount: data.submittedCount
      };
    }
  }
});

// src/mounts/overlay.mount.dom.ts
function _bind_CornerTrigger_3(handle, rt, destroyRootOnDispose) {
  const transforms = rt.transforms ?? {};
  void transforms;
  const cleanups = [];
  let tornDown = false;
  const teardown = () => {
    if (tornDown) return;
    tornDown = true;
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      try {
        cleanups[i]();
      } catch {
      }
    }
    cleanups.length = 0;
  };
  const dispose = () => {
    teardown();
    if (destroyRootOnDispose) handle.destroy();
  };
  if (handle.onSignal) {
    try {
      cleanups.push(handle.onSignal("opened", () => rt.send("openClicked")));
    } catch (_err) {
      dispose();
      throw _err;
    }
  }
  const sync = (views) => {
    void views;
    const patch = {};
    patch["openedDisabled"] = !rt.canAccept("openClicked");
    handle.setSignalDisabled?.("opened", Boolean(patch["openedDisabled"]));
    handle.update(patch);
  };
  return { sync, teardown, dispose };
}
function _bind_CornerDock_2(handle, rt, destroyRootOnDispose) {
  const transforms = rt.transforms ?? {};
  void transforms;
  const cleanups = [];
  let tornDown = false;
  let _sub_0 = null;
  cleanups.push(() => {
    if (_sub_0) {
      _sub_0.dispose();
      _sub_0 = null;
    }
    pcmClearSlot(handle, "content");
  });
  const teardown = () => {
    if (tornDown) return;
    tornDown = true;
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      try {
        cleanups[i]();
      } catch {
      }
    }
    cleanups.length = 0;
  };
  const dispose = () => {
    teardown();
    if (destroyRootOnDispose) handle.destroy();
  };
  const sync = (views) => {
    void views;
    const patch = {};
    {
      let _mountedNow = false;
      if (!_sub_0) {
        const _ch = pcmCreateDomComp(rt, "CornerTrigger");
        const _bound = _bind_CornerTrigger_3(_ch, rt, true);
        try {
          _bound.sync(views);
        } catch (_err) {
          _bound.dispose();
          throw _err;
        }
        _sub_0 = { variant: "CornerTrigger", handle: _ch, sync: _bound.sync, dispose: _bound.dispose };
        _mountedNow = true;
      } else {
        _sub_0.sync(views);
      }
      pcmCommitSlot(handle, "content", _sub_0.handle.root, patch, _mountedNow);
      if (_mountedNow) pcmFocusAutofocus(_sub_0.handle.root);
    }
    handle.update(patch);
  };
  return { sync, teardown, dispose };
}
function _bind_PointCue_5(handle, rt, destroyRootOnDispose) {
  const transforms = rt.transforms ?? {};
  void transforms;
  const cleanups = [];
  let tornDown = false;
  const teardown = () => {
    if (tornDown) return;
    tornDown = true;
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      try {
        cleanups[i]();
      } catch {
      }
    }
    cleanups.length = 0;
  };
  const dispose = () => {
    teardown();
    if (destroyRootOnDispose) handle.destroy();
  };
  if (handle.onSignal) {
    try {
      cleanups.push(handle.onSignal("exited", () => rt.send("exitClicked")));
    } catch (_err) {
      dispose();
      throw _err;
    }
  }
  const sync = (views) => {
    void views;
    const patch = {};
    patch["message"] = pcmGetPath(views, ["ui", "cueMessage"]);
    patch["closable"] = pcmGetPath(views, ["ui", "closableCue"]);
    patch["confirmation"] = pcmGetPath(views, ["ui", "confirmationCue"]);
    patch["exitedDisabled"] = !rt.canAccept("exitClicked");
    handle.setSignalDisabled?.("exited", Boolean(patch["exitedDisabled"]));
    handle.update(patch);
  };
  return { sync, teardown, dispose };
}
function _bind_CueDock_4(handle, rt, destroyRootOnDispose) {
  const transforms = rt.transforms ?? {};
  void transforms;
  const cleanups = [];
  let tornDown = false;
  let _sub_0 = null;
  cleanups.push(() => {
    if (_sub_0) {
      _sub_0.dispose();
      _sub_0 = null;
    }
    pcmClearSlot(handle, "content");
  });
  const teardown = () => {
    if (tornDown) return;
    tornDown = true;
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      try {
        cleanups[i]();
      } catch {
      }
    }
    cleanups.length = 0;
  };
  const dispose = () => {
    teardown();
    if (destroyRootOnDispose) handle.destroy();
  };
  const sync = (views) => {
    void views;
    const patch = {};
    {
      let _mountedNow = false;
      if (!_sub_0) {
        const _ch = pcmCreateDomComp(rt, "PointCue");
        const _bound = _bind_PointCue_5(_ch, rt, true);
        try {
          _bound.sync(views);
        } catch (_err) {
          _bound.dispose();
          throw _err;
        }
        _sub_0 = { variant: "PointCue", handle: _ch, sync: _bound.sync, dispose: _bound.dispose };
        _mountedNow = true;
      } else {
        _sub_0.sync(views);
      }
      pcmCommitSlot(handle, "content", _sub_0.handle.root, patch, _mountedNow);
      if (_mountedNow) pcmFocusAutofocus(_sub_0.handle.root);
    }
    handle.update(patch);
  };
  return { sync, teardown, dispose };
}
function _bind_FeedbackComposer_7(handle, rt, destroyRootOnDispose) {
  const transforms = rt.transforms ?? {};
  void transforms;
  const cleanups = [];
  let tornDown = false;
  const teardown = () => {
    if (tornDown) return;
    tornDown = true;
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      try {
        cleanups[i]();
      } catch {
      }
    }
    cleanups.length = 0;
  };
  const dispose = () => {
    teardown();
    if (destroyRootOnDispose) handle.destroy();
  };
  if (handle.onSignal) {
    try {
      cleanups.push(handle.onSignal("commentChanged", (payload) => {
        const views = rt.getViews();
        void views;
        rt.send("commentEdited", { "value": pcmReadPayloadField(payload, "value") });
      }));
      cleanups.push(handle.onSignal("cancelled", () => rt.send("cancelClicked")));
      cleanups.push(handle.onSignal("submitted", () => rt.send("submitClicked")));
    } catch (_err) {
      dispose();
      throw _err;
    }
  }
  const sync = (views) => {
    void views;
    const patch = {};
    patch["comment"] = pcmGetPath(views, ["ui", "comment"]);
    patch["submitLabel"] = pcmGetPath(views, ["ui", "submitLabel"]);
    patch["strict"] = pcmGetPath(views, ["ui", "hideSpots"]);
    patch["requireComment"] = pcmGetPath(views, ["ui", "requireComment"]);
    patch["hasError"] = pcmGetPath(views, ["ui", "hasError"]);
    patch["errorMessage"] = pcmGetPath(views, ["ui", "errorMessage"]);
    patch["cancelledDisabled"] = !rt.canAccept("cancelClicked");
    patch["commentChangedDisabled"] = !rt.canAccept("commentEdited");
    patch["submittedDisabled"] = !rt.canAccept("submitClicked");
    handle.setSignalDisabled?.("commentChanged", Boolean(patch["commentChangedDisabled"]));
    handle.setSignalDisabled?.("cancelled", Boolean(patch["cancelledDisabled"]));
    handle.setSignalDisabled?.("submitted", Boolean(patch["submittedDisabled"]));
    handle.update(patch);
  };
  return { sync, teardown, dispose };
}
function _bind_ComposerScrim_6(handle, rt, destroyRootOnDispose) {
  const transforms = rt.transforms ?? {};
  void transforms;
  const cleanups = [];
  let tornDown = false;
  let _sub_0 = null;
  cleanups.push(() => {
    if (_sub_0) {
      _sub_0.dispose();
      _sub_0 = null;
    }
    pcmClearSlot(handle, "content");
  });
  const teardown = () => {
    if (tornDown) return;
    tornDown = true;
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      try {
        cleanups[i]();
      } catch {
      }
    }
    cleanups.length = 0;
  };
  const dispose = () => {
    teardown();
    if (destroyRootOnDispose) handle.destroy();
  };
  const sync = (views) => {
    void views;
    const patch = {};
    {
      let _mountedNow = false;
      if (!_sub_0) {
        const _ch = pcmCreateDomComp(rt, "FeedbackComposer");
        const _bound = _bind_FeedbackComposer_7(_ch, rt, true);
        try {
          _bound.sync(views);
        } catch (_err) {
          _bound.dispose();
          throw _err;
        }
        _sub_0 = { variant: "FeedbackComposer", handle: _ch, sync: _bound.sync, dispose: _bound.dispose };
        _mountedNow = true;
      } else {
        _sub_0.sync(views);
      }
      pcmCommitSlot(handle, "content", _sub_0.handle.root, patch, _mountedNow);
      if (_mountedNow) pcmFocusAutofocus(_sub_0.handle.root);
    }
    handle.update(patch);
  };
  return { sync, teardown, dispose };
}
function _bind_OverlayRoot_1(handle, rt, destroyRootOnDispose) {
  const transforms = rt.transforms ?? {};
  void transforms;
  const cleanups = [];
  let tornDown = false;
  let _when_0 = null;
  cleanups.push(() => {
    if (_when_0) {
      _when_0.dispose();
      _when_0 = null;
    }
    pcmClearSlot(handle, "corner");
  });
  let _when_1 = null;
  cleanups.push(() => {
    if (_when_1) {
      _when_1.dispose();
      _when_1 = null;
    }
    pcmClearSlot(handle, "cue");
  });
  let _when_2 = null;
  cleanups.push(() => {
    if (_when_2) {
      _when_2.dispose();
      _when_2 = null;
    }
    pcmClearSlot(handle, "composer");
  });
  const teardown = () => {
    if (tornDown) return;
    tornDown = true;
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      try {
        cleanups[i]();
      } catch {
      }
    }
    cleanups.length = 0;
  };
  const dispose = () => {
    teardown();
    if (destroyRootOnDispose) handle.destroy();
  };
  const sync = (views) => {
    void views;
    const patch = {};
    if (Boolean(pcmGetPath(views, ["ui", "isIdle"]))) {
      let _mountedNow = false;
      if (!_when_0) {
        const _ch = pcmCreateDomComp(rt, "CornerDock");
        const _bound = _bind_CornerDock_2(_ch, rt, true);
        try {
          _bound.sync(views);
        } catch (_err) {
          _bound.dispose();
          throw _err;
        }
        _when_0 = { variant: "CornerDock", handle: _ch, sync: _bound.sync, dispose: _bound.dispose };
        _mountedNow = true;
      } else {
        _when_0.sync(views);
      }
      pcmCommitSlot(handle, "corner", _when_0.handle.root, patch, _mountedNow);
      if (_mountedNow) pcmFocusAutofocus(_when_0.handle.root);
    } else if (_when_0) {
      _when_0.dispose();
      _when_0 = null;
      pcmCommitSlot(handle, "corner", null, patch, true);
    } else {
      pcmCommitSlot(handle, "corner", null, patch, false);
    }
    if (Boolean(pcmGetPath(views, ["ui", "showCue"]))) {
      let _mountedNow = false;
      if (!_when_1) {
        const _ch = pcmCreateDomComp(rt, "CueDock");
        const _bound = _bind_CueDock_4(_ch, rt, true);
        try {
          _bound.sync(views);
        } catch (_err) {
          _bound.dispose();
          throw _err;
        }
        _when_1 = { variant: "CueDock", handle: _ch, sync: _bound.sync, dispose: _bound.dispose };
        _mountedNow = true;
      } else {
        _when_1.sync(views);
      }
      pcmCommitSlot(handle, "cue", _when_1.handle.root, patch, _mountedNow);
      if (_mountedNow) pcmFocusAutofocus(_when_1.handle.root);
    } else if (_when_1) {
      _when_1.dispose();
      _when_1 = null;
      pcmCommitSlot(handle, "cue", null, patch, true);
    } else {
      pcmCommitSlot(handle, "cue", null, patch, false);
    }
    if (Boolean(pcmGetPath(views, ["ui", "isComposing"]))) {
      let _mountedNow = false;
      if (!_when_2) {
        const _ch = pcmCreateDomComp(rt, "ComposerScrim");
        const _bound = _bind_ComposerScrim_6(_ch, rt, true);
        try {
          _bound.sync(views);
        } catch (_err) {
          _bound.dispose();
          throw _err;
        }
        _when_2 = { variant: "ComposerScrim", handle: _ch, sync: _bound.sync, dispose: _bound.dispose };
        _mountedNow = true;
      } else {
        _when_2.sync(views);
      }
      pcmCommitSlot(handle, "composer", _when_2.handle.root, patch, _mountedNow);
      if (_mountedNow) pcmFocusAutofocus(_when_2.handle.root);
    } else if (_when_2) {
      _when_2.dispose();
      _when_2 = null;
      pcmCommitSlot(handle, "composer", null, patch, true);
    } else {
      pcmCommitSlot(handle, "composer", null, patch, false);
    }
    handle.update(patch);
  };
  return { sync, teardown, dispose };
}
function mountOverlayRootDom(handle, rt) {
  let root = null;
  const unsubs = [];
  const flushTask = {
    depth: 0,
    alive: true,
    flush() {
      if (root && flushTask.alive) root.sync(rt.getViews());
    }
  };
  const scheduleSync = () => {
    if (!flushTask.alive) return;
    if (rt.scheduler) {
      rt.scheduler.schedule(flushTask);
    } else {
      flushTask.flush();
    }
  };
  try {
    root = _bind_OverlayRoot_1(handle, rt, true);
    root.sync(rt.getViews());
    const _viewNames = ["ui"];
    if (typeof rt.subscribeView === "function" && _viewNames.length > 0) {
      for (let i = 0; i < _viewNames.length; i += 1) {
        unsubs.push(rt.subscribeView(_viewNames[i], scheduleSync));
      }
    } else {
      unsubs.push(rt.subscribe(scheduleSync));
    }
  } catch (_err) {
    flushTask.alive = false;
    for (let i = unsubs.length - 1; i >= 0; i -= 1) {
      try {
        unsubs[i]();
      } catch {
      }
    }
    unsubs.length = 0;
    if (root) {
      root.dispose();
    }
    throw _err;
  }
  const activeRoot = root;
  return () => {
    flushTask.alive = false;
    for (let i = unsubs.length - 1; i >= 0; i -= 1) {
      try {
        unsubs[i]();
      } catch {
      }
    }
    unsubs.length = 0;
    activeRoot.dispose();
  };
}

// src/index.js
var SVG_NS2 = "http://www.w3.org/2000/svg";
var COMPILED_SHADOW_CSS = [
  tokens_pc_default.replace(":root {", ":root, :host {"),
  surfaces_pc_default,
  paraglide_pc_default,
  runtime_pc_default
].join("\n");
var cachedShadowSheet = null;
function getShadowStyleSheet() {
  if (!cachedShadowSheet && typeof CSSStyleSheet !== "undefined") {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(COMPILED_SHADOW_CSS);
    cachedShadowSheet = sheet;
  }
  return cachedShadowSheet;
}
function rectsOverlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}
function buildCssSelector(el) {
  if (!el || el.nodeType !== 1) return "";
  if (el.id) return `#${el.id}`;
  const parts = [];
  let cur = el;
  for (let depth = 0; cur && cur.nodeType === 1 && depth < 4; depth += 1) {
    let seg = cur.tagName.toLowerCase();
    const pcId = cur.getAttribute?.("data-pc-id");
    if (pcId) {
      parts.unshift(`${seg}[data-pc-id="${pcId}"]`);
      break;
    }
    const cls = typeof cur.className === "string" ? cur.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
    if (cls.length) seg += `.${cls.join(".")}`;
    parts.unshift(seg);
    cur = cur.parentElement;
  }
  return parts.join(" > ");
}
function inspectElementAtPoint(clientX, clientY, ignoreHost) {
  const els = document.elementsFromPoint(clientX, clientY);
  const el = els.find((node) => node && node !== ignoreHost && !ignoreHost?.contains(node));
  if (!el || el === document.documentElement || el === document.body) return null;
  let cur = el;
  let pcId = "";
  let dwSrc = "";
  const breadcrumbs = [];
  for (let i = 0; cur && i < 6; i += 1) {
    if (!pcId && cur.getAttribute?.("data-pc-id")) pcId = cur.getAttribute("data-pc-id");
    if (!dwSrc && cur.getAttribute?.("data-dw-src")) dwSrc = cur.getAttribute("data-dw-src");
    const tag = cur.tagName?.toLowerCase();
    if (tag && tag !== "html" && tag !== "body") breadcrumbs.push(tag);
    cur = cur.parentElement;
  }
  const r = el.getBoundingClientRect();
  const vw = Math.max(window.innerWidth, 1);
  const vh = Math.max(window.innerHeight, 1);
  const rawLabel = (el.getAttribute?.("aria-label") || el.textContent || el.tagName || "").trim().replace(/\s+/g, " ");
  const label = truncateCodePoints(rawLabel, 48);
  return {
    rect: r,
    breadcrumbs,
    spot: {
      label: label || pcId || el.tagName.toLowerCase(),
      detail: dwSrc || pcId || "",
      pcId,
      srcHint: dwSrc,
      selector: buildCssSelector(el),
      x: clamp01(r.left / vw),
      y: clamp01(r.top / vh),
      width: clamp01(r.width / vw),
      height: clamp01(r.height / vh)
    }
  };
}
function strokeToSvgPath(points) {
  if (!points || points.length < 2) return "";
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 1; i < points.length; i += 1) {
    d += ` L ${points[i].x.toFixed(1)} ${points[i].y.toFixed(1)}`;
  }
  return d;
}
var ParaglideChannelElement = class extends HTMLElement {
  static get observedAttributes() {
    return ["endpoint", "project-id", "repo", "privacy", "theme", "mode", "auth-token"];
  }
  constructor() {
    super();
    this._shadow = this.attachShadow({ mode: "open" });
    this._sessionPrefix = globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 12) : Math.random().toString(36).slice(2, 14);
    this._errorRing = [];
    this._redactions = [];
    this._pendingDoodle = null;
    this._pendingBreadcrumbs = [];
    this._pendingTapPoint = null;
    this._cleanupCapture = null;
    this._unmount = null;
    this._unsubCapture = null;
    this._group = null;
    this._ctx = null;
    this._onKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === "." || e.code === "Period")) {
        e.preventDefault();
        const ui = this._ctx?.views.ui();
        if (ui?.isIdle || ui?.isConfirming) this._ctx.in.openClicked();
        else this._ctx?.in.exitClicked();
        return;
      }
      if (e.key === "Escape") {
        const ui = this._ctx?.views.ui();
        if (ui && !ui.isIdle) {
          e.preventDefault();
          if (ui.isComposing) this._ctx.in.cancelClicked();
          else this._ctx.in.exitClicked();
        }
      }
    };
    this._onWindowError = (e) => {
      if (this.privacy === "strict") return;
      this._errorRing.push(truncateCodePoints(String(e?.message || "Unhandled error"), 200));
      if (this._errorRing.length > 20) this._errorRing.shift();
    };
  }
  get endpoint() {
    return this.getAttribute("endpoint") || "/__paraglide";
  }
  get projectId() {
    return this.getAttribute("project-id") || "demo";
  }
  get repo() {
    return this.getAttribute("repo") || "";
  }
  get authToken() {
    return this.getAttribute("auth-token") || "";
  }
  // Fail-closed privacy parsing: omitted or exact case-insensitive "standard" -> standard;
  // any other explicit value (e.g. "Strict", "strict", "local_only") -> strict!
  get privacy() {
    const raw = this.getAttribute("privacy");
    if (raw == null || raw.trim() === "") return "standard";
    return raw.trim().toLowerCase() === "standard" ? "standard" : "strict";
  }
  get theme() {
    return (this.getAttribute("theme") || "").trim().toLowerCase() === "light" ? "light" : "dark";
  }
  get mode() {
    return this.getAttribute("mode") || "dev";
  }
  connectedCallback() {
    this._syncThemeAttr();
    this._mount();
    window.addEventListener("keydown", this._onKeyDown);
    window.addEventListener("error", this._onWindowError);
  }
  disconnectedCallback() {
    window.removeEventListener("keydown", this._onKeyDown);
    window.removeEventListener("error", this._onWindowError);
    this._teardownCapture();
    this._unsubCapture?.();
    this._unmount?.();
    this._group?.dispose();
    this._unsubCapture = null;
    this._unmount = null;
    this._group = null;
    this._ctx = null;
    this._shadow.replaceChildren();
  }
  attributeChangedCallback(name) {
    if (name === "theme") this._syncThemeAttr();
    if (name === "privacy") {
      if (this.privacy === "strict") this._errorRing = [];
      this._ctx?.in.privacyChanged({ strict: this.privacy === "strict" });
    }
  }
  _syncThemeAttr() {
    if (this.theme === "light") this.setAttribute("data-pc-variant", "light");
    else this.removeAttribute("data-pc-variant");
  }
  _mount() {
    if (this._ctx) return;
    this._shadow.replaceChildren();
    const sheet = getShadowStyleSheet();
    if (sheet && "adoptedStyleSheets" in this._shadow) {
      this._shadow.adoptedStyleSheets = [sheet];
    }
    const rootHandle = createOverlayRoot();
    this._shadow.appendChild(rootHandle.root);
    const self = this;
    const io = defineOverlayIo({
      effects: {
        async sendFeedback(input, ctx) {
          try {
            const submissionId = `sub_${self._sessionPrefix}_${input.draftSeq}`;
            const caseId = await self._sendSubmission(submissionId, input.comment, input.spot, ctx.signal);
            self._pendingDoodle = null;
            self._pendingBreadcrumbs = [];
            self._pendingTapPoint = null;
            self._redactions = [];
            return ctx.ok(caseId);
          } catch (err) {
            return ctx.fail(`Could not send: ${err?.message || err}`);
          }
        }
      }
    });
    this._group = createMachineGroup({ clock: realClock });
    this._ctx = createOverlayContext({
      pure: overlayPure,
      io,
      ports: { host: this },
      group: this._group,
      initialData: { flow: { strict: this.privacy === "strict", devMode: this.mode === "dev" } },
      enforceProperties: true
    });
    const components = {
      CornerDock: () => createCornerDock(),
      CornerTrigger: () => createCornerTrigger(),
      CueDock: () => createCueDock(),
      PointCue: () => createPointCue(),
      ComposerScrim: () => {
        const scrim = createComposerScrim();
        scrim.root.addEventListener("click", (ev) => {
          if (ev.target === scrim.root) self._ctx?.in.cancelClicked();
        });
        return scrim;
      },
      FeedbackComposer: () => {
        const comp = createFeedbackComposer();
        const field = comp.nodes.field;
        const origUpdate = comp.update.bind(comp);
        comp.update = (patch) => {
          if (patch && Object.prototype.hasOwnProperty.call(patch, "comment")) {
            const nextVal = patch.comment == null ? "" : String(patch.comment);
            if (field.value !== nextVal) field.value = nextVal;
          }
          origUpdate(patch);
        };
        field.addEventListener("keydown", (ev) => {
          if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
            ev.preventDefault();
            ev.stopPropagation();
            self._ctx?.in.submitClicked();
            return;
          }
          if (ev.key !== "Escape") {
            ev.stopPropagation();
          }
        });
        queueMicrotask(() => field.focus());
        return comp;
      }
    };
    const rt = createPcmDomRuntime(this._ctx, components);
    this._unmount = mountOverlayRootDom(rootHandle, rt);
    const syncCaptureSlot = () => {
      const ui = this._ctx?.views.ui();
      if (ui?.isTapping) {
        if (!this._cleanupCapture) this._mountCaptureSurface(rootHandle);
      } else {
        this._teardownCapture();
        rootHandle.slots.capture.clear();
        if (ui?.isIdle) {
          this._redactions = [];
          this._pendingDoodle = null;
          this._pendingBreadcrumbs = [];
          this._pendingTapPoint = null;
        }
      }
    };
    this._unsubCapture = this._ctx.subscribeView("ui", syncCaptureSlot);
    syncCaptureSlot();
  }
  _mountCaptureSurface(rootHandle) {
    const shield = createCaptureShield();
    const hoverBox = createHoverHighlight();
    hoverBox.root.style.display = "none";
    const doodleLayer = createDoodleLayer();
    const liveSvg = doodleLayer.root;
    const liveRedact = createRedactionBox();
    liveRedact.root.style.display = "none";
    const mountedNodes = [shield.root, hoverBox.root, liveSvg, liveRedact.root];
    const renderRedactions = () => {
      const existing = mountedNodes.slice(4);
      existing.forEach((n) => n.remove());
      mountedNodes.length = 4;
      for (const r of this._redactions) {
        const box = createRedactionBox();
        box.root.style.left = `${r.x}px`;
        box.root.style.top = `${r.y}px`;
        box.root.style.width = `${r.w}px`;
        box.root.style.height = `${r.h}px`;
        mountedNodes.push(box.root);
      }
      rootHandle.slots.capture.set(mountedNodes);
    };
    let drag = null;
    shield.root.addEventListener("pointermove", (e) => {
      if (drag) {
        if (drag.kind === "redact") {
          const x = Math.min(drag.startX, e.clientX);
          const y = Math.min(drag.startY, e.clientY);
          const w = Math.abs(e.clientX - drag.startX);
          const h = Math.abs(e.clientY - drag.startY);
          liveRedact.root.style.display = "block";
          liveRedact.root.style.left = `${x}px`;
          liveRedact.root.style.top = `${y}px`;
          liveRedact.root.style.width = `${w}px`;
          liveRedact.root.style.height = `${h}px`;
          return;
        }
        if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) >= 8) {
          drag.moved = true;
          hoverBox.root.style.display = "none";
        }
        if (drag.moved) {
          drag.points.push({ x: e.clientX, y: e.clientY });
          while (liveSvg.firstChild) liveSvg.removeChild(liveSvg.firstChild);
          const path = document.createElementNS(SVG_NS2, "path");
          path.setAttribute("d", strokeToSvgPath(drag.points));
          path.setAttribute("fill", "none");
          path.setAttribute("stroke", "currentColor");
          path.setAttribute("stroke-width", "2.5");
          path.setAttribute("stroke-linecap", "round");
          path.setAttribute("stroke-linejoin", "round");
          liveSvg.appendChild(path);
        }
        return;
      }
      const inspected = inspectElementAtPoint(e.clientX, e.clientY, this);
      if (inspected) {
        hoverBox.root.style.display = "block";
        hoverBox.root.style.left = `${inspected.rect.left}px`;
        hoverBox.root.style.top = `${inspected.rect.top}px`;
        hoverBox.root.style.width = `${inspected.rect.width}px`;
        hoverBox.root.style.height = `${inspected.rect.height}px`;
      } else {
        hoverBox.root.style.display = "none";
      }
    });
    shield.root.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const inspected = inspectElementAtPoint(e.clientX, e.clientY, this);
      drag = {
        kind: e.shiftKey ? "redact" : "tap-or-doodle",
        startX: e.clientX,
        startY: e.clientY,
        moved: false,
        points: [{ x: e.clientX, y: e.clientY }],
        inspected
      };
      shield.root.setPointerCapture?.(e.pointerId);
    });
    shield.root.addEventListener("pointerup", (e) => {
      if (!drag) return;
      const done = drag;
      drag = null;
      if (done.kind === "redact") {
        liveRedact.root.style.display = "none";
        const x = Math.min(done.startX, e.clientX);
        const y = Math.min(done.startY, e.clientY);
        const w = Math.abs(e.clientX - done.startX);
        const h = Math.abs(e.clientY - done.startY);
        if (w >= 8 && h >= 8) {
          this._redactions.push({ x, y, w, h });
          renderRedactions();
        }
        return;
      }
      const vw = Math.max(window.innerWidth, 1);
      const vh = Math.max(window.innerHeight, 1);
      this._pendingDoodle = done.moved ? done.points : null;
      this._pendingBreadcrumbs = done.inspected?.breadcrumbs || [];
      this._pendingTapPoint = { x: clamp01(e.clientX / vw), y: clamp01(e.clientY / vh) };
      const spot = done.inspected?.spot || {
        label: "Selected area",
        detail: "",
        pcId: "",
        srcHint: "",
        selector: "",
        x: clamp01(done.startX / vw),
        y: clamp01(done.startY / vh),
        width: 0.05,
        height: 0.05
      };
      this._ctx?.in.spotTapped({ spot });
    });
    renderRedactions();
    this._cleanupCapture = () => {
      shield.destroy();
      hoverBox.destroy();
      doodleLayer.destroy();
      liveRedact.destroy();
    };
  }
  _teardownCapture() {
    if (this._cleanupCapture) {
      this._cleanupCapture();
      this._cleanupCapture = null;
    }
  }
  async _sendSubmission(id, commentText, spot, signal) {
    const isStrict = this.privacy === "strict";
    const vw = Math.max(window.innerWidth, 1);
    const vh = Math.max(window.innerHeight, 1);
    const targetRepo = this.repo || (this.mode === "dev" ? "local/dev" : this.projectId);
    const destinationVisibility = "private";
    const privacyMode = isStrict ? "strict" : "standard";
    const normalizedRedactions = isStrict ? [] : this._redactions.map((r) => ({
      x: clamp01(r.x / vw),
      y: clamp01(r.y / vh),
      width: clamp01(r.w / vw),
      height: clamp01(r.h / vh)
    }));
    const targets = [];
    if (!isStrict && spot) {
      const box = { x: spot.x, y: spot.y, w: spot.width, h: spot.height };
      const redacted = normalizedRedactions.some(
        (r) => rectsOverlap({ x: r.x, y: r.y, w: r.width, h: r.height }, box)
      );
      targets.push({
        pc_id: spot.pcId || null,
        src_hint: spot.srcHint || null,
        selector: spot.selector || null,
        label: redacted ? null : spot.label || null,
        text_preview: redacted ? null : spot.label || null,
        breadcrumbs: this._pendingBreadcrumbs || [],
        rect: { x: spot.x, y: spot.y, width: spot.width, height: spot.height }
      });
    }
    const marks = [];
    if (!isStrict) {
      if (this._pendingDoodle?.length >= 2) {
        marks.push({
          kind: "doodle",
          points: this._pendingDoodle.map((pt) => [clamp01(pt.x / vw), clamp01(pt.y / vh)])
        });
      }
      if (this._pendingTapPoint) {
        marks.push({
          kind: "pin",
          pin_number: 1,
          x: this._pendingTapPoint.x,
          y: this._pendingTapPoint.y,
          text: commentText
        });
      }
      for (const rect of normalizedRedactions) {
        marks.push({ kind: "solid_redact", rect });
      }
    }
    const capture = {
      note: commentText,
      targets,
      marks,
      screenshots: {},
      context: {
        app: this.projectId,
        env: this.mode,
        // Strip query string by default so URL tokens/secrets never leak into captures.
        route: isStrict ? null : window.location.pathname,
        recent_errors: isStrict ? [] : this._errorRing.slice(-10)
      }
    };
    const payloadSha = await canonicalConsentSha256(capture, targetRepo, destinationVisibility, privacyMode);
    const headers = { "Content-Type": "application/json" };
    const token = typeof this.getAuthToken === "function" ? await this.getAuthToken() : this.authToken;
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const res = await fetch(`${this.endpoint}/v1/submissions/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers,
      signal,
      body: JSON.stringify({
        submission_id: id,
        privacy_mode: privacyMode,
        capture,
        consent: {
          payload_sha256: payloadSha,
          target_repo: targetRepo,
          destination_visibility: destinationVisibility
        }
      })
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status}${text ? ` \u2014 ${text.slice(0, 120)}` : ""}`);
    }
    const data = await res.json();
    return data.case_id || id;
  }
};
if (typeof customElements !== "undefined" && !customElements.get("paraglide-channel")) {
  customElements.define("paraglide-channel", ParaglideChannelElement);
}
function mountParaglide(options = {}) {
  if (typeof document === "undefined" || !document.body) {
    return { element: null, update() {
    }, unmount() {
    } };
  }
  const existing = document.querySelector('paraglide-channel[data-paraglide-managed="true"]');
  const el = existing || document.createElement("paraglide-channel");
  el.setAttribute("data-paraglide-managed", "true");
  const applyOptions = (opts) => {
    if (opts.endpoint) el.setAttribute("endpoint", opts.endpoint);
    else if (!el.getAttribute("endpoint")) el.setAttribute("endpoint", "/__paraglide");
    if (opts.projectId) el.setAttribute("project-id", opts.projectId);
    if (opts.repo) el.setAttribute("repo", opts.repo);
    if (opts.mode) el.setAttribute("mode", opts.mode);
    if (opts.theme) el.setAttribute("theme", opts.theme);
    if (opts.privacy) el.setAttribute("privacy", opts.privacy);
    if (opts.authToken) el.setAttribute("auth-token", opts.authToken);
    if (typeof opts.getAuthToken === "function") {
      el.getAuthToken = opts.getAuthToken;
    }
  };
  applyOptions(options);
  const attach = () => {
    if (!el.isConnected) {
      document.body.appendChild(el);
    }
  };
  let cancelled = false;
  if (options.probeHealth && typeof fetch === "function") {
    const base = String(options.endpoint || "/__paraglide").replace(/\/$/, "");
    fetch(`${base}/healthz`, { method: "GET", credentials: "same-origin" }).then((res) => {
      if (!cancelled && res.ok) attach();
    }).catch(() => {
    });
  } else {
    attach();
  }
  return {
    element: el,
    update: applyOptions,
    unmount: () => {
      cancelled = true;
      if (el.isConnected) el.remove();
    }
  };
}
export {
  ParaglideChannelElement,
  inspectElementAtPoint,
  mountParaglide
};
//! Zero-dependency launch-fenced HSM runtime for `.machine` v0.
//!
//! Guarantees:
//! - Real Harel/Samek hierarchical states (LCA exit innermost-out, enter outermost-in,
//!   ancestor-field preservation on sibling transitions, leaf-to-root event bubbling).
//! - Orthogonal multi-machine regions per context.
//! - Keyed multi-instance machines (`each <keyField>: string | u64`) with per-instance
//!   effect/resource/timer fencing and unkeyed broadcast routing.
//! - Fixed (`after 2s`) and dynamic (`after retryDelayMs`) state-scoped timers via `ClockPort`.
//! - Three monotonic fence tokens: `activationId` (per state node), `launchId` (per effect run),
//!   and `handleId` (per keyed resource handle) + auto-attached key on emits.
//! - Open-vs-abort resource cleanup race safety.
