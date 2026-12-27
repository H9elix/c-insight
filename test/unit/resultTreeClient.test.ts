import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runInNewContext } from "node:vm";
import { resultTreeClientScript } from "../../src/views/resultTreeWebview";
import { horizontalCallClient } from "../../src/views/horizontalCallClient";

/** A small event/DOM harness; executes the shipped browser handlers, not copied logic. */
class Element {
  children: Element[] = [];
  parent?: Element;
  className = "";
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes: Record<string, string> = {};
  listeners = new Map<string, (event: any) => void>();
  textContent = "";
  value = "";
  hidden = false;
  scrollTop = 0;
  scrollLeft = 0;
  clientWidth = 600;
  clientHeight = 240;
  offsetWidth = 160;
  offsetHeight = 40;
  id = "";
  focused = false;
  onFocus?: () => void;
  scrollCalls: Array<{top:number;behavior:string}> = [];
  constructor(readonly tag = "div") {}
  getContext(): null { return null; }
  classList = {
    contains: (name: string): boolean => this.className.split(" ").includes(name),
    toggle: (name: string, enabled: boolean): void => {
      const names = new Set(this.className.split(" "));
      if (enabled) names.add(name); else names.delete(name);
      this.className = [...names].join(" ");
    },
  };
  addEventListener(name: string, callback: (event: any) => void): void { this.listeners.set(name, callback); }
  setAttribute(name: string, value: string): void { this.attributes[name] = value; }
  removeAttribute(name: string): void { delete this.attributes[name]; }
  append(...nodes: Element[]): void {
    for (const node of nodes) {
      if (node.tag === "fragment") this.append(...node.children);
      else { node.parent = this; this.children.push(node); }
    }
  }
  replaceChildren(...nodes: Element[]): void { this.children = []; this.append(...nodes); }
  closest(selector: string): Element | undefined {
    const matches = selector.startsWith(".") ? this.className.split(" ").includes(selector.slice(1)) : this.tag === selector;
    return matches ? this : this.parent?.closest(selector);
  }
  contains(other: Element): boolean { return other === this || this.children.some((child) => child.contains(other)); }
  focus(): void { this.focused = true; this.onFocus?.(); }
  scrollTo(options: {top:number;behavior:string}): void { this.scrollCalls.push(options); this.scrollTop=options.top; }
  get firstElementChild(): Element | undefined { return this.children[0]; }
}

function harness(persistentFilter = false, trackInteraction = false, selectFirstMatch = false, deferFrames = false, callTree = false) {
  const elements = new Map(["tree", "canvas", "filter", "menu", "collapse", "filter-toggle", "toolbar", "filter-clear", "empty", "status"]
    .map((id) => [id, new Element()]));
  elements.get("toolbar")!.hidden = !persistentFilter;
  elements.get("toolbar")!.dataset.persistentFilter = String(persistentFilter);
  elements.get("toolbar")!.dataset.trackInteraction = String(trackInteraction);
  elements.get("toolbar")!.dataset.selectFirstMatch = String(selectFirstMatch);
  let activeElement: Element | undefined;
  for (const element of elements.values()) element.onFocus = () => {
    for (const other of elements.values()) other.focused = false;
    element.focused = true; activeElement = element;
  };
  const frames: Array<() => void> = [];
  const documentListeners = new Map<string, Array<(event: any) => void>>();
  let documentFocused = false, reducedMotion = false;
  const messages: any[] = [];
  const windowListeners = new Map<string, (event: any) => void>();
  let now = 1_000;
  let resizeCallback: (() => void) | undefined, nextTimer = 0;
  const timers = new Map<number, () => void>();
  runInNewContext((callTree ? horizontalCallClient : "") + resultTreeClientScript, {
    Element, Date: { now: () => now },
    getComputedStyle: () => ({fontWeight:"400", fontSize:"13px", fontFamily:"sans-serif"}),
    acquireVsCodeApi: () => ({ postMessage: (value: unknown) => messages.push(value), getState: () => ({}), setState: () => undefined }),
    document: {
      get activeElement() { return activeElement; },
      body: new Element("body"),
      getElementById: (id: string) => elements.get(id),
      createElement: (tag: string) => new Element(tag),
      createElementNS: (_ns: string, tag: string) => new Element(tag),
      createDocumentFragment: () => new Element("fragment"),
      createTextNode: (text: string) => Object.assign(new Element("text"), { textContent: text }),
      hasFocus: () => documentFocused,
      addEventListener: (name: string, listener: (event: any) => void) => documentListeners.set(name, [...documentListeners.get(name) ?? [], listener]),
    },
    window: { addEventListener: (name: string, listener: (event: any) => void) => windowListeners.set(name, listener), innerWidth: 600, innerHeight: 400,
      matchMedia: () => ({matches:reducedMotion}) },
    requestAnimationFrame: (callback: () => void) => { if (deferFrames) frames.push(callback); else callback(); },
    queueMicrotask: (callback: () => void) => callback(),
    ResizeObserver: class { constructor(callback: () => void) { resizeCallback = callback; } observe(): void {} },
    setTimeout: (callback: () => void) => { timers.set(++nextTimer, callback); return nextTimer; },
    clearTimeout: (id: number) => { timers.delete(id); },
  });
  const receive = (data: unknown): void => { windowListeners.get("message")!({ data }); };
  const state = (expanded = false, count = 1): void => {
    receive({ type: "state", doubleClickInterval: 500,
      rows: Array.from({ length: count }, (_, index) => ({
        id: `node-${index}`, label: `function_${index}`, description: "source.c:12",
        depth: 0, expanded, expandable: true, navigable: true,
        position: index + 1, siblings: count, icon: "symbol-function", actions: [],
      })),
    });
  };
  const dispatch = (type: string, target: Element, extra = {}): void => {
    elements.get("tree")!.listeners.get(type)!({
      target, detail: 1, preventDefault: () => undefined, stopPropagation: () => undefined, ...extra,
    });
  };
  const focus = (focused: boolean): void => {
    documentFocused = focused;
    if (!focused) { activeElement = undefined; for (const element of elements.values()) element.focused = false; }
    for (const listener of documentListeners.get(focused ? "focusin" : "focusout") ?? []) listener({});
    windowListeners.get(focused ? "focus" : "blur")?.({});
  };
  const input = (value: string): number => {
    focus(true); elements.get("filter")!.focus(); elements.get("filter")!.value = value;
    elements.get("filter")!.listeners.get("input")!({});
    return messages.at(-1)?.inputRevision ?? 0;
  };
  return { elements, messages, state, dispatch, receive, focus, input,
    shortcut: (extra = {}) => documentListeners.get("keydown")!.forEach(listener =>
      listener({key:"f",ctrlKey:true,preventDefault() {},stopPropagation() {},...extra})),
    filterKey: (key: string, extra = {}) => elements.get("filter")!.listeners.get("keydown")!({ key, preventDefault: () => undefined, ...extra }),
    flushFrames: () => { const pending = frames.splice(0); pending.forEach(frame => frame()); },
    advance: (ms: number) => { now += ms; },
    reducedMotion: (enabled:boolean) => { reducedMotion=enabled; },
    resize: (height: number) => { elements.get("tree")!.clientHeight = height; resizeCallback?.(); },
    flushResize: () => { const callbacks = [...timers.values()]; timers.clear(); callbacks.forEach(callback => callback()); } };
}

describe("custom result tree browser interaction", () => {
  it("switches the branch control for loaded, folded and filtered results only", () => {
    const h = harness();
    h.elements.get("toolbar")!.dataset.treeControls = "true";
    const state = () => h.messages.filter(m => m.type === "treeState").at(-1);
    const group = {id:"group", label:"Group", depth:0, expandable:true, expanded:false};
    h.receive({type:"state",rows:[group]});
    assert.equal(state().branches, false);
    for (const expanded of [true, false]) {
      h.receive({type:"state",sharedQuery:"item",rows:[{...group,loadedBranch:true,expanded}]});
      assert.equal(state().branches, true);
      assert.equal(state().expanded, expanded);
    }
    symbolHierarchy(h);
    h.input("read");
    assert(state().expanded);
    h.receive({type:"filterExpansion",expand:false});
    assert(state().branches && !state().expanded);
  });

  it("opens only the focused local filter, searches folded descendants, and closes on Escape", () => {
    const h = harness();
    h.shortcut({shiftKey:true}); assert(h.elements.get("toolbar")!.hidden);
    h.shortcut(); assert(h.elements.get("filter")!.focused);
    assert.equal(h.messages.at(-1).type, "filterVisibility");
    symbolHierarchy(h); h.input("frame");
    assert.deepEqual(renderedIds(h), ["scope","nested","read","write"]);
    h.filterKey("Escape"); assert(h.elements.get("toolbar")!.hidden);
    assert.deepEqual(renderedIds(h), ["scope"]);
  });

  it("sends a single shared filter instead of refiltering paged results", () => {
    const h = harness();
    h.receive({type:"state",sharedQuery:"",rows:[{id:"r",label:"Line 7"}]});
    h.shortcut(); h.input("query"); h.input("query text"); h.flushResize();
    assert.deepEqual(h.messages.filter(m => m.type==="filter").map(m=>m.query), ["query text"]);
    assert.deepEqual(renderedIds(h), ["r"]);
    h.filterKey("Escape"); assert.equal(h.messages.at(-1).query, "");
  });

  it("runs actions once per click, Enter or Space, never on arrow focus or the second click", () => {
    const h = harness();
    h.receive({type:"state",rows:[{id:"fix",label:"Fix",actionable:true}]});
    h.dispatch("keydown",h.elements.get("tree")!,{key:"ArrowDown"});
    const row = h.elements.get("canvas")!.children[0];
    assert(row.classList.contains("action"));
    assert(!h.messages.some(m => m.type==="activate"));
    h.dispatch("click", row); h.dispatch("click", row, {detail:2});
    assert.equal(h.messages.filter(m => m.type==="activate").length,1);
    for (const key of ["Enter", " "]) h.dispatch("keydown", h.elements.get("tree")!, {key});
    assert.deepEqual(h.messages.filter(m => m.type==="activate").map(m => m.id), ["fix","fix","fix"]);
  });

  it("switches call layouts locally and keeps navigation separate from expanding and filtering", () => {
    const h = harness(false, false, false, false, true);
    const tree = h.elements.get("tree")!, canvas = h.elements.get("canvas")!;
    const items = () => canvas.children.filter(el => el.classList.contains("row"));
    const rows = [
      {id:"root",label:"report",callLine:3,depth:0,expandable:true,expanded:true},
      {id:"first",label:"add",callLine:12,depth:1,parent:"root",expandable:true},
      {id:"second",label:"add",callLine:25,depth:1,parent:"root"},
      {id:"third",label:"main",callLine:36,depth:1,parent:"root"},
    ].map(row => ({...row,navigable:true}));
    h.receive({type:"state",rows});
    h.dispatch("click",items()[2]);
    h.messages.length = 0;
    h.receive({type:"callLayout",horizontal:true});
    assert(tree.classList.contains("horizontal"));
    assert.equal(canvas.children[0].tag, "svg");
    assert.equal(items()[2].children[3].textContent, ":25");
    assert.equal(items()[2].attributes["aria-selected"], "true");
    assert.equal(h.messages.length, 0);
    h.dispatch("click",items()[1]);
    h.dispatch("click",items()[1],{detail:2});
    assert.deepEqual(h.messages.map(m => m.intent), ["preview","open"]);
    h.dispatch("click",items()[1].children[0]);
    assert.equal(h.messages.at(-1).type,"expand");
    assert.equal(h.messages.at(-1).id,"first");
    h.messages.length = 0;
    h.input("add");
    assert.deepEqual(items().map(el=>el.dataset.id), ["root","first","second"]);
    h.dispatch("click",items()[0].children[0]);
    assert.equal(items().length, 1);
    h.dispatch("keydown",tree,{key:"ArrowRight"});
    assert.equal(items().length, 3);
    h.input("");
    h.dispatch("keydown",tree,{key:"ArrowLeft"});
    assert.equal(h.messages.length, 1);
    assert.equal(h.messages[0].expanded, false);
    h.receive({type:"callLayout",horizontal:false});
    assert.equal(items()[0].attributes["aria-selected"], "true");
    assert.equal(canvas.children[0].tag, "div");
    assert.equal(h.messages.length, 1);
  });

  it("selects the first filtered result without stealing input focus or activating it", () => {
    const h = harness(true, true, true); h.state(false, 10);
    h.dispatch("click", h.elements.get("canvas")!.children[5]);
    h.messages.length = 0;
    h.input("function_");
    const selected = h.elements.get("canvas")!.children.filter(row => row.classList.contains("selected"));
    assert.equal(selected.length, 1); assert.equal(selected[0].dataset.id, "node-0");
    assert(h.elements.get("filter")!.focused); assert(!h.elements.get("tree")!.focused);
    assert.equal(h.messages.filter(message => message.type === "activate").length, 0);
    h.filterKey("Enter");
    assert.equal(h.messages.at(-1).id, "node-0"); assert.equal(h.messages.at(-1).intent, "open");
    assert(h.elements.get("filter")!.focused);
  });

  it("reselects after input and backspace, but never opens a hidden stale selection", () => {
    const h = harness(true, true, true); h.state(false, 10);
    h.input("function_8"); h.filterKey("Enter"); assert.equal(h.messages.at(-1).id, "node-8");
    h.input("function_"); h.filterKey("Enter"); assert.equal(h.messages.at(-1).id, "node-0");
    h.input("no match"); const before = h.messages.length; h.filterKey("Enter");
    assert.equal(h.messages.length, before);
    assert.equal(h.elements.get("filter")!.attributes["aria-activedescendant"], undefined);
    assert.equal(h.elements.get("canvas")!.children.length, 0);
  });

  it("skips ancestor context and non-navigable rows and enters the selected matching child", () => {
    const h = harness(true, true, true);
    const parent = {id:"parent",label:"Container",depth:0,expandable:true,navigable:true};
    const action = {id:"action",label:"read action",depth:1,parent:"parent",navigable:false,actionable:true};
    const child = {id:"child",label:"reader",depth:1,parent:"parent",navigable:true};
    const next = {id:"next",label:"read_next",depth:1,parent:"parent",navigable:true};
    h.receive({type:"state",rows:[parent],filterRows:[parent,action,child,next]});
    h.input("read");
    assert.equal(h.elements.get("canvas")!.children.find(row => row.classList.contains("selected"))!.dataset.id, "child");
    h.filterKey("ArrowDown"); assert(h.elements.get("tree")!.focused);
    h.dispatch("keydown", h.elements.get("tree")!, {key:"ArrowDown"});
    assert.equal(h.messages.at(-1).id, "next");
    h.receive({type:"patch",rows:[{...next,description:"metadata"}]});
    assert.equal(h.elements.get("canvas")!.children.find(row => row.classList.contains("selected"))!.dataset.id, "next");
    h.input("rea"); h.filterKey("Enter"); assert.equal(h.messages.at(-1).id, "child");
  });

  it("flushes the latest filter before Enter even before the scheduled animation frame", () => {
    const h = harness(true, true, true, true); h.state(false, 10);
    h.input("function_1"); h.input("function_8"); h.filterKey("Enter");
    assert.equal(h.messages.at(-1).id, "node-8");
    h.flushFrames(); assert.equal(h.messages.filter(message => message.type === "activate").length, 1);
  });

  it("does not open a result when Enter confirms an IME composition", () => {
    const h = harness(true, true, true); h.state(false, 3);
    h.elements.get("filter")!.listeners.get("compositionstart")!({});
    h.input("function_1"); h.filterKey("Enter");
    h.elements.get("filter")!.listeners.get("compositionend")!({});
    h.filterKey("Enter", {isComposing:true}); h.filterKey("Enter", {keyCode:229});
    assert.equal(h.messages.filter(message => message.type === "activate").length, 0);
    h.filterKey("Enter", {keyCode:13}); assert.equal(h.messages.at(-1).id, "node-1");
  });

  it("replaces removed candidates during filtering, and leaves non-opted-in views unchanged", () => {
    const h = harness(true, true, true); h.state(false, 3); h.input("function");
    h.receive({type:"state",rows:[{id:"replacement",label:"function_new",depth:0,navigable:true}]});
    h.filterKey("Enter"); assert.equal(h.messages.at(-1).id, "replacement");
    const unchanged = harness(true, true); unchanged.state(); unchanged.input("function");
    unchanged.filterKey("Enter");
    assert.equal(unchanged.messages.filter(message => message.type === "activate").length, 0);
  });
  it("restores the followed target after repeated expanded wheel browsing, including when already out of view (CI-REG-056)",()=>{
    const h=harness(true,true),tree=h.elements.get("tree")!;
    h.resize(120);h.state(false,100);h.receive({type:"autoFollowPolicy",blocked:false});
    h.receive({type:"autoFollow",id:"node-50",clear:"ifHidden",reveal:true,inputRevision:0});
    for(const [cycle,offset] of [200,1800,400].entries()){
      h.resize(480);tree.listeners.get("wheel")!({});tree.scrollTop=offset;h.flushResize();
      assert.equal(tree.scrollTop,offset,"Expanded browsing must not be interrupted");
      assert.equal(h.messages.filter(message=>message.type==="viewportClipped").length,cycle);
      h.resize(120);h.flushResize();
      assert.equal(h.messages.filter(message=>message.type==="viewportClipped").length,cycle+1);
      h.receive({type:"autoFollow",id:"node-50",clear:"never",reveal:true,inputRevision:0});
      assert.equal(tree.scrollTop,1152);assert.equal(tree.scrollCalls.at(-1)?.behavior,"smooth");
    }
  });

  it("respects reduced motion and cancels only an in-flight resize scroll when wheel browsing resumes",()=>{
    const h=harness(true,true),tree=h.elements.get("tree")!;
    h.resize(480);h.state(false,100);h.receive({type:"autoFollowPolicy",blocked:false});
    const follow={type:"autoFollow",id:"node-50",reveal:true,inputRevision:0};
    h.receive({...follow,clear:"ifHidden"});h.resize(120);h.flushResize();h.receive({...follow,clear:"never"});
    assert.equal(tree.scrollCalls.at(-1)?.behavior,"smooth");
    tree.scrollTop=1100;tree.listeners.get("wheel")!({});
    assert.equal(tree.scrollCalls.at(-1)?.behavior,"auto");assert.equal(tree.scrollTop,1100);
    h.resize(480);tree.scrollTop=200;h.resize(120);h.flushResize();h.reducedMotion(true);
    h.receive({...follow,clear:"never"});
    assert.equal(tree.scrollTop,1152);assert.equal(tree.scrollCalls.at(-1)?.behavior,"auto");
  });

  it("keeps a manually scrolled target in place if it remains visible after contraction",()=>{
    const h=harness(true,true),tree=h.elements.get("tree")!;
    h.resize(480);h.state(false,100);h.receive({type:"autoFollowPolicy",blocked:false});
    h.receive({type:"autoFollow",id:"node-50",clear:"ifHidden",reveal:true,inputRevision:0});
    tree.listeners.get("wheel")!({});tree.scrollTop=1150;h.resize(120);h.flushResize();
    assert.equal(tree.scrollTop,1150);assert.equal(h.messages.some(message=>message.type==="viewportClipped"),false);
  });

  for(const interruption of ["focus","lock","query","navigation"]){
    it(`stops resize animation on ${interruption} without applying an old correction`,()=>{
      const h=harness(true,true),tree=h.elements.get("tree")!;
      h.resize(480);h.state(false,100);h.receive({type:"autoFollowPolicy",blocked:false});
      const follow={type:"autoFollow",id:"node-50",reveal:true,inputRevision:0};
      h.receive({...follow,clear:"ifHidden"});h.resize(120);h.flushResize();h.receive({...follow,clear:"never"});
      assert.equal(tree.scrollCalls.at(-1)?.behavior,"smooth");tree.scrollTop=1100;
      if(interruption==="focus")h.focus(true);
      else if(interruption==="lock")h.receive({type:"autoFollowPolicy",blocked:true});
      else if(interruption==="query")h.input("new query");
      else h.receive({type:"reveal",id:"node-2",focus:false,select:false});
      assert.equal(tree.scrollCalls.at(-1)?.behavior,"auto");const position=tree.scrollTop;
      h.receive({...follow,clear:"never"});assert.equal(tree.scrollTop,position);
    });
  }

  it("reports an automatically followed row clipped by shrink once after geometry settles (CI-REG-056)", () => {
    const h = harness(true, true), tree = h.elements.get("tree")!;
    h.resize(480); h.state(false, 100); h.receive({type:"autoFollowPolicy",blocked:false});
    h.receive({type:"autoFollow",id:"node-50",clear:"ifHidden",reveal:true,inputRevision:0});
    assert.equal(tree.scrollTop,972);
    h.resize(360); h.resize(240); h.resize(120);
    assert.equal(tree.scrollTop,972);
    assert.equal(h.messages.filter(message=>message.type==="viewportClipped").length,0);
    h.flushResize();
    assert.deepEqual(h.messages.filter(message=>message.type==="viewportClipped").map(message=>({...message})),[{type:"viewportClipped",id:"node-50",inputRevision:0}]);
    h.receive({type:"autoFollow",id:"node-50",clear:"never",reveal:true,inputRevision:0});
    assert.equal(tree.scrollTop,1152);
    h.flushResize();assert.equal(h.messages.filter(message=>message.type==="viewportClipped").length,1);
    const before=tree.scrollTop;h.resize(110);h.flushResize();assert.equal(tree.scrollTop,before);
    assert.equal(h.messages.filter(message=>message.type==="viewportClipped").length,1,"Visible rows must not be recentered");
  });

  it("does not use resize correction to clear a changed filter or recenter an already visible row", () => {
    const h=harness(true,true),tree=h.elements.get("tree")!;
    h.resize(480);h.state(false,100);h.receive({type:"autoFollowPolicy",blocked:false});
    h.receive({type:"autoFollow",id:"node-50",clear:"ifHidden",reveal:true,inputRevision:0});
    h.resize(120);h.input("function_1");h.focus(false);h.flushResize();
    assert.equal(h.messages.some(message=>message.type==="viewportClipped"),false);
    h.receive({type:"autoFollow",id:"node-50",clear:"never",reveal:true,inputRevision:1});
    assert.equal(h.elements.get("filter")!.value,"function_1");
    h.input("");h.focus(false);h.receive({type:"autoFollow",id:"node-50",clear:"ifHidden",reveal:true,inputRevision:2});
    const before=tree.scrollTop;h.receive({type:"autoFollow",id:"node-50",clear:"never",reveal:true,inputRevision:2});
    assert.equal(tree.scrollTop,before);
  });
  it("defers a clipped target across a temporarily zero-height viewport",()=>{
    const h=harness(true,true);h.resize(480);h.state(false,100);h.receive({type:"autoFollowPolicy",blocked:false});
    h.receive({type:"autoFollow",id:"node-50",clear:"ifHidden",reveal:true,inputRevision:0});
    h.resize(0);h.flushResize();assert.equal(h.messages.some(message=>message.type==="viewportClipped"),false);
    h.resize(120);h.flushResize();assert.equal(h.messages.filter(message=>message.type==="viewportClipped").length,1);
  });

  it("corrects filtered symbol projections by stable ID without changing their query",()=>{
    const h=harness(true,true),tree=h.elements.get("tree")!;
    const rows=Array.from({length:100},(_,index)=>({id:`node-${index}`,label:`function_${index}`,depth:0}));
    h.resize(480);h.receive({type:"state",rows,filterRows:rows});
    h.receive({type:"autoFollowPolicy",blocked:false});const revision=h.input("function_");h.focus(false);
    h.receive({type:"autoFollow",id:"node-50",clear:"ifHidden",reveal:true,inputRevision:revision});
    assert.equal(tree.scrollTop,972);h.resize(120);h.flushResize();
    assert.equal(h.messages.filter(message=>message.type==="viewportClipped").length,1);
    h.receive({type:"autoFollow",id:"node-50",clear:"never",reveal:true,inputRevision:revision});
    assert.equal(tree.scrollTop,1152);assert.equal(h.elements.get("filter")!.value,"function_");
  });

  for(const interruption of ["focus","lock","wheel","hide","newTarget","removeTarget"]){
    it(`cancels pending resize correction after ${interruption}`,()=>{
      const h=harness(true,true),tree=h.elements.get("tree")!;
      h.resize(480);h.state(false,100);h.receive({type:"autoFollowPolicy",blocked:false});
      h.receive({type:"autoFollow",id:"node-50",clear:"ifHidden",reveal:true,inputRevision:0});h.resize(120);
      if(interruption==="focus")h.focus(true);
      else if(interruption==="lock")h.receive({type:"autoFollowPolicy",blocked:true});
      else if(interruption==="wheel")tree.listeners.get("wheel")?.({});
      else if(interruption==="hide")h.resize(0);
      else if(interruption==="newTarget")h.receive({type:"autoFollow",id:"node-2",clear:"ifHidden",reveal:true,inputRevision:0});
      else h.state(false,5);
      h.flushResize();assert.equal(h.messages.some(message=>message.type==="viewportClipped"),false);
    });
  }

  function symbolHierarchy(h: ReturnType<typeof harness>, highlight = false, expanded = false): void {
    const root = { id: "scope", label: "Codec", depth: 0, expandable: true, expanded: false, navigable: true, icon: "symbol-class" };
    const group = { id: "nested", parent: "scope", label: "Packet", depth: 1, expandable: true, expanded: false, navigable: true, icon: "symbol-struct" };
    const read = { id: "read", parent: "nested", label: "read_frame", filterText: "read_frame", description: "Editor center", depth: 2, navigable: true,
      icon: "symbol-function", highlights: highlight ? [[0, 10]] : undefined };
    const write = { id: "write", parent: "nested", label: "write_frame", depth: 2, navigable: true, icon: "symbol-function" };
    h.receive({ type: "state", rows: expanded ? [root, group, read, write] : [root], filterRows: [root, group, read, write] });
  }
  const renderedIds = (h: ReturnType<typeof harness>) => h.elements.get("canvas")!.children.map(row => row.dataset.id);

  it("filters nested symbols in collapsed branches and keeps their ancestor context without host expansion", () => {
    const h = harness(true); symbolHierarchy(h);
    assert.deepEqual(renderedIds(h), ["scope"]);
    h.input("READ_FRAME");
    assert.deepEqual(renderedIds(h), ["scope", "nested", "read"]);
    assert.equal(h.elements.get("canvas")!.children[0].attributes["aria-expanded"], "true");
    assert.equal(h.messages.some(message => message.type === "expand"), false);
    h.input("Editor center");
    assert.deepEqual(renderedIds(h), []); assert.equal(h.elements.get("empty")!.hidden, false);
    h.elements.get("filter-clear")!.listeners.get("click")!({});
    assert.deepEqual(renderedIds(h), ["scope"]);
    assert.equal(h.elements.get("canvas")!.children[0].attributes["aria-expanded"], "false");
  });

  it("opens filtered descendants with the existing preview/double-click behavior", () => {
    const h = harness(true); symbolHierarchy(h); h.input("read");
    const label = h.elements.get("canvas")!.children[2].children[2];
    h.dispatch("click", label); h.advance(100); h.dispatch("click", label, { detail: 2 });
    assert.deepEqual(h.messages.filter(message => message.type === "activate").map(message => [message.id, message.intent]), [["read", "preview"], ["read", "open"]]);
    assert.equal(h.messages.some(message => message.type === "expand"), false);
  });

  it("collapses search branches locally and restores the ordinary tree on clear", () => {
    const h = harness(true); symbolHierarchy(h); h.input("frame");
    h.dispatch("click", h.elements.get("canvas")!.children[0].children[0]);
    assert.deepEqual(renderedIds(h), ["scope"]);
    symbolHierarchy(h, true); assert.deepEqual(renderedIds(h), ["scope"]);
    h.dispatch("keydown", h.elements.get("tree")!, { key: "ArrowRight" });
    assert.deepEqual(renderedIds(h), ["scope", "nested", "read", "write"]);
    h.receive({type:"filterExpansion",expand:false});
    assert.deepEqual(renderedIds(h), ["scope"]);
    h.input("read"); assert.deepEqual(renderedIds(h), ["scope", "nested", "read"]);
    h.elements.get("filter")!.listeners.get("keydown")!({ key: "Escape" });
    assert.deepEqual(renderedIds(h), ["scope"]);
    assert.equal(h.messages.some(message => message.type === "expand" || message.type === "collapseAll"), false);
  });

  it("preserves a symbol query and scroll through center reveals and metadata updates", () => {
    const h = harness(true); symbolHierarchy(h); h.input("read");
    const tree = h.elements.get("tree")!; tree.scrollTop = 24;
    h.receive({ type: "reveal", id: "scope", focus: false, select: false });
    assert.equal(tree.scrollTop, 24); assert.equal(h.elements.get("filter")!.value, "read");
    symbolHierarchy(h, true);
    assert.deepEqual(renderedIds(h), ["scope", "nested", "read"]);
    assert(h.elements.get("canvas")!.children[2].children[2].children.some(child => child.className === "highlight"));
    assert.equal(h.elements.get("filter")!.value, "read");
  });

  it("retains a matching symbol query during unfocused follow by stable row identity", () => {
    const h = harness(true, true); symbolHierarchy(h, false, true);
    h.receive({ type: "autoFollowPolicy", blocked: false });
    const revision = h.input("read"); h.focus(false);
    h.receive({ type: "autoFollow", id: "read", clear: "ifHidden", reveal: true, inputRevision: revision });
    assert.equal(h.elements.get("filter")!.value, "read", "Search projections contain row copies, not the host row object");
    assert.deepEqual(renderedIds(h), ["scope", "nested", "read"]);
  });

  it("clears a symbol query only after a successful open leaves the view, unless locked", () => {
    const h = harness(true, true); symbolHierarchy(h, false, true);
    h.receive({ type: "autoFollowPolicy", blocked: false });
    const revision = h.input("read");
    const action = { type: "autoFollow", id: "read", clear: "always", reveal: true, inputRevision: revision };
    h.receive(action); assert.equal(h.elements.get("filter")!.value, "read");
    h.focus(false); h.receive({ type: "autoFollowPolicy", blocked: true });
    h.receive(action); assert.equal(h.elements.get("filter")!.value, "read");
    h.receive({ type: "autoFollowPolicy", blocked: false }); h.receive(action);
    assert.equal(h.elements.get("filter")!.value, "");
    assert.equal(h.elements.get("filter")!.focused, false);
  });

  it("clears an opened collapsed symbol without expanding ancestors when reveal is disabled", () => {
    const h = harness(true, true); symbolHierarchy(h);
    h.receive({ type: "autoFollowPolicy", blocked: false });
    const revision = h.input("read"); h.focus(false);
    h.receive({ type: "autoFollow", id: "read", clear: "always", reveal: false, inputRevision: revision });
    assert.equal(h.elements.get("filter")!.value, "");
    assert.deepEqual(renderedIds(h), ["scope"]);
    assert.equal(h.messages.some(message => message.type === "expand"), false);
  });

  it("defers symbol follow while searching and clears a hiding query only after blur", () => {
    const h = harness(true, true); symbolHierarchy(h, false, true);
    h.receive({ type: "autoFollowPolicy", blocked: false });
    const revision = h.input("write");
    const action = { type: "autoFollow", id: "read", clear: "ifHidden", reveal: true, inputRevision: revision };
    h.receive(action); assert.equal(h.elements.get("filter")!.value, "write");
    h.focus(false); h.receive(action);
    assert.equal(h.elements.get("filter")!.value, "");
    assert.equal(h.messages.some(message => message.type === "activate" || message.type === "expand"), false);
  });

  it("keeps a large materialized symbol index virtualized and filters it without requests", () => {
    const h = harness(true);
    const root = { id: "scope", label: "LargeType", depth: 0, expandable: true, expanded: false };
    const members = Array.from({ length: 10000 }, (_, index) => ({
      id: `member-${index}`, label: `field_${index}`, parent: "scope", depth: 1, navigable: true,
    }));
    h.receive({ type: "state", rows: [root], filterRows: [root, ...members] });
    h.input("FIELD_9999"); assert.deepEqual(renderedIds(h), ["scope", "member-9999"]);
    h.input("field_");
    assert(h.elements.get("canvas")!.children.length < 50);
    assert.equal(h.elements.get("canvas")!.style.height, "240024px");
    assert.equal(h.messages.some(message => message.type !== "ready"), false);
  });

  for (const expanded of [false, true]) {
    it(`opens on a second name click without ${expanded ? "collapsing" : "expanding"} the branch`, () => {
      const h = harness(); h.state(expanded);
      const row = h.elements.get("canvas")!.children[0];
      const label = row.children[2];
      h.dispatch("click", label);
      h.advance(100);
      h.dispatch("click", label, { detail: 2 });
      h.dispatch("dblclick", label, { detail: 2 });
      assert.deepEqual(h.messages.filter((message) => message.type === "activate").map((message) => message.intent), ["preview", "open"]);
      assert.equal(h.messages.some((message) => message.type === "expand"), false);
      assert.equal(row.attributes["aria-expanded"], String(expanded));
    });
  }

  it("uses the arrow only for expansion and does not navigate even on double click", () => {
    const h = harness(); h.state();
    const arrow = h.elements.get("canvas")!.children[0].children[0];
    h.dispatch("click", arrow);
    h.dispatch("click", arrow, { detail: 2 });
    h.dispatch("dblclick", arrow, { detail: 2 });
    const actions = h.messages.filter((message) => message.type !== "ready");
    assert.equal(actions.length, 1);
    assert.equal(actions[0].type, "expand");
    assert.equal(actions[0].expanded, true);
  });

  it("keeps Enter navigation separate from right/left keyboard expansion", () => {
    const h = harness(); h.state();
    const label = h.elements.get("canvas")!.children[0].children[2];
    h.dispatch("click", label);
    h.dispatch("keydown", h.elements.get("tree")!, { key: "Enter" });
    assert.equal(h.messages.at(-1).type, "activate");
    assert.equal(h.messages.at(-1).intent, "open");
    h.dispatch("keydown", h.elements.get("tree")!, { key: "ArrowRight" });
    assert.equal(h.messages.at(-1).type, "expand");
  });

  it("keeps repeated slow clicks as previews and virtualizes a large result list", () => {
    const h = harness(); h.state(false, 10_000);
    const canvas = h.elements.get("canvas")!;
    assert.ok(canvas.children.length < 50);
    assert.equal(canvas.style.height, "240000px");
    const label = canvas.children[0].children[2];
    h.dispatch("click", label); h.advance(600); h.dispatch("click", label);
    assert.equal(h.messages.some((message) => message.intent === "open"), false);
  });

  it("filters every loaded file by cached name/path, exposes clear, and does not request navigation", () => {
    const h = harness(true); h.state(false, 10000);
    const filter = h.elements.get("filter")!;
    const change = () => filter.listeners.get("input")!({});
    filter.value = "FUNCTION_9999"; change();
    assert.equal(h.elements.get("canvas")!.children.length, 1);
    assert.equal(h.elements.get("filter-clear")!.hidden, false);
    filter.value = "missing.c"; change();
    assert.equal(h.elements.get("empty")!.hidden, false);
    assert.equal(h.elements.get("canvas")!.children.length, 0);
    h.elements.get("filter-clear")!.listeners.get("click")!({});
    assert.equal(filter.value, "");
    assert.equal(filter.focused, true);
    assert.equal(h.elements.get("filter-clear")!.hidden, true);
    assert.equal(h.elements.get("canvas")!.style.height, "240000px");
    assert.equal(h.messages.some(message => message.type === "activate"), false);
    h.receive({ type: "state", rows: [{ id: "path", label: "main.c", filterText: "root/src/main.c", description: "src" }] });
    filter.value = "SRC/MAIN.C"; change();
    assert.equal(h.elements.get("canvas")!.children.length, 1);
  });

  it("retains persistent input across refresh/reveal and does not reveal filtered-out active files", () => {
    const h = harness(true); h.state(false, 3);
    const filter = h.elements.get("filter")!;
    filter.value = "function_2"; filter.listeners.get("input")!({});
    h.elements.get("tree")!.scrollTop = 17;
    h.receive({ type: "reveal", id: "node-0", focus: false, select: false });
    assert.equal(filter.value, "function_2");
    assert.equal(h.elements.get("tree")!.scrollTop, 17);
    h.state(false, 3);
    assert.equal(filter.value, "function_2");
    filter.listeners.get("keydown")!({ key: "Escape" });
    assert.equal(filter.value, "");
    assert.equal(filter.hidden, false);
  });

  it("preserves the existing reveal-clears-filter behavior for ordinary result windows", () => {
    const h = harness(); h.state();
    h.elements.get("filter")!.value = "not-found";
    h.receive({ type: "reveal", id: "node-0", focus: false, select: false });
    assert.equal(h.elements.get("filter")!.value, "");
    assert.equal(h.elements.get("canvas")!.children.length, 1);
  });

  it("patches active-file presentation without clearing input, selection or full data", () => {
    const h = harness(true); h.state(false, 2);
    h.elements.get("filter")!.value = "function_1";
    h.elements.get("filter")!.listeners.get("input")!({});
    h.receive({ type: "patch", rows: [{ id: "node-1", label: "function_1", description: "Active file",
      navigable: true, depth: 0, position: 2, siblings: 2, highlights: [[0, 10]], actions: [] }] });
    assert.equal(h.elements.get("filter")!.value, "function_1");
    assert.equal(h.elements.get("canvas")!.children.length, 1);
    assert.equal(h.elements.get("canvas")!.children[0].children[3].textContent, "Active file");
    h.receive({ type: "status", status: "Limit reached" });
    assert.equal(h.elements.get("status")!.textContent, "Limit reached");
    assert.equal(h.messages.some(message => message.type === "activate"), false);
  });

  it("tracks the whole file view and only clears a successful open after focus leaves", () => {
    const h = harness(true, true); h.state(false, 30);
    h.receive({ type: "autoFollowPolicy", blocked: false });
    const revision = h.input("function_2");
    h.receive({ type: "autoFollow", id: "node-2", clear: "always", reveal: true, inputRevision: revision });
    assert.equal(h.elements.get("filter")!.value, "function_2", "Typing focus must protect the query");
    h.focus(false);
    h.receive({ type: "autoFollow", id: "node-2", clear: "always", reveal: true, inputRevision: revision });
    assert.equal(h.elements.get("filter")!.value, "");
    assert.equal(h.elements.get("filter")!.focused, false, "Automatic clear must not focus the input");
    assert.equal(h.messages.at(-1).focused, false);
  });

  it("only clears nonempty filters if ordinary follow would hide the active file", () => {
    const h = harness(true, true); h.state(false, 30);
    h.receive({ type: "autoFollowPolicy", blocked: false });
    const revision = h.input("function_2"); h.focus(false);
    h.receive({ type: "autoFollow", id: "node-2", clear: "ifHidden", reveal: true, inputRevision: revision });
    assert.equal(h.elements.get("filter")!.value, "function_2");
    h.receive({ type: "autoFollow", id: "node-0", clear: "ifHidden", reveal: true, inputRevision: revision });
    assert.equal(h.elements.get("filter")!.value, "");
    assert.equal(h.elements.get("filter")!.focused, false);
  });

  it("keeps locked input and scroll intact but still allows manual clear", () => {
    const h = harness(true, true); h.state(false, 30);
    const revision = h.input("function_2"); h.focus(false);
    h.elements.get("tree")!.scrollTop = 43;
    h.receive({ type: "autoFollowPolicy", blocked: true });
    h.receive({ type: "autoFollow", id: "node-20", clear: "always", reveal: true, inputRevision: revision });
    assert.equal(h.elements.get("filter")!.value, "function_2");
    assert.equal(h.elements.get("tree")!.scrollTop, 43);
    h.elements.get("filter-clear")!.listeners.get("click")!({});
    assert.equal(h.elements.get("filter")!.value, "");
    assert.equal(h.elements.get("filter")!.focused, true);
  });

  it("rejects a delayed open and its ordinary follow fallback after newer input", () => {
    const h = harness(true, true); h.state(false, 30);
    h.receive({ type: "autoFollowPolicy", blocked: false });
    const previous = h.input("function_0");
    const current = h.input("function_2"); h.focus(false);
    h.receive({ type: "autoFollow", id: "node-0", clear: "always", reveal: true, inputRevision: previous });
    h.receive({ type: "autoFollow", id: "node-0", clear: "ifHidden", reveal: true, inputRevision: current });
    assert.equal(h.elements.get("filter")!.value, "function_2");
    h.focus(true); h.focus(false);
    h.receive({ type: "autoFollow", id: "node-0", clear: "ifHidden", reveal: true, inputRevision: current });
    assert.equal(h.elements.get("filter")!.value, "", "A new deliberate focus cycle resumes following");
  });

  it("lets an explicit unlock resume following after an old open was rejected", () => {
    const h = harness(true, true); h.state(false, 3);
    h.receive({ type: "autoFollowPolicy", blocked: false });
    const previous = h.input("function_0");
    const current = h.input("function_2"); h.focus(false);
    h.receive({ type: "autoFollow", id: "node-0", clear: "always", reveal: true, inputRevision: previous });
    h.receive({ type: "autoFollowPolicy", blocked: true });
    h.receive({ type: "autoFollowPolicy", blocked: false });
    h.receive({ type: "autoFollow", id: "node-0", clear: "ifHidden", reveal: true, inputRevision: current });
    assert.equal(h.elements.get("filter")!.value, "");
    assert.equal(h.elements.get("filter")!.focused, false);
  });

  it("centers the opened file after clearing a filtered list without taking focus", () => {
    const h = harness(true, true); h.state(false, 100);
    h.receive({ type: "autoFollowPolicy", blocked: false });
    const revision = h.input("function_50"); h.focus(false);
    h.receive({ type: "autoFollow", id: "node-50", clear: "always", reveal: true, inputRevision: revision });
    assert.equal(h.elements.get("filter")!.value, "");
    assert.equal(h.elements.get("tree")!.scrollTop, 1092);
    assert.equal(h.elements.get("filter")!.focused, false);
  });

  it("centers editor-tab targets in both scroll directions and retains a matching query", () => {
    const h = harness(true, true); h.state(false, 100);
    h.receive({ type: "autoFollowPolicy", blocked: false });
    const revision = h.input("function_"); h.focus(false);
    h.receive({ type: "autoFollow", id: "node-60", clear: "ifHidden", reveal: true, inputRevision: revision });
    assert.equal(h.elements.get("tree")!.scrollTop, 1332);
    h.receive({ type: "autoFollow", id: "node-20", clear: "ifHidden", reveal: true, inputRevision: revision });
    assert.equal(h.elements.get("tree")!.scrollTop, 372);
    assert.equal(h.elements.get("filter")!.value, "function_");
  });

  it("centers an already visible new target and uses its filtered position", () => {
    const h = harness(true, true); h.state(false, 100);
    h.receive({ type: "autoFollowPolicy", blocked: false });
    h.receive({ type: "autoFollow", id: "node-8", clear: "ifHidden", reveal: true, inputRevision: 0 });
    assert.equal(h.elements.get("tree")!.scrollTop, 84);
    const revision = h.input("function_5"); h.focus(false);
    h.receive({ type: "autoFollow", id: "node-54", clear: "ifHidden", reveal: true, inputRevision: revision });
    assert.equal(h.elements.get("filter")!.value, "function_5");
    assert.equal(h.elements.get("tree")!.scrollTop, 12);
  });

  for (const [count, index, height, expected] of [[100, 0, 240, 0], [100, 99, 240, 2160], [3, 1, 240, 0], [100, 50, 360, 1032]]) {
    it(`clamps centered target ${index}/${count} within a ${height}px list`, () => {
      const h = harness(true, true); h.state(false, count);
      h.elements.get("tree")!.clientHeight = height;
      h.receive({ type: "autoFollowPolicy", blocked: false });
      h.receive({ type: "autoFollow", id: `node-${index}`, clear: "ifHidden", reveal: true, inputRevision: 0 });
      assert.equal(h.elements.get("tree")!.scrollTop, expected);
    });
  }

  it("does not recenter repeated metadata for a visible file until a new focus cycle", () => {
    const h = harness(true, true); h.state(false, 100);
    h.receive({ type: "autoFollowPolicy", blocked: false });
    const follow = { type: "autoFollow", id: "node-50", clear: "ifHidden", reveal: true, inputRevision: 0 };
    h.receive(follow);
    const tree = h.elements.get("tree")!;
    tree.scrollTop = 1100;
    h.receive(follow);
    assert.equal(tree.scrollTop, 1100);
    h.focus(true); h.focus(false);
    h.receive(follow);
    assert.equal(tree.scrollTop, 1092);
  });
});
