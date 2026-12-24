import * as logging from "../../src/diagnostics/logger";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, it } from "node:test";
import ts from "typescript";
import { COMMANDS, INTERNAL_COMMANDS } from "../../src/ids";
import * as ids from "../../src/ids";
import { TreeLocationClickClassifier } from "../../src/utils/treeLocationInteraction";

function fixture() {
  const state = { persistent: undefined as boolean | undefined };
  const uri = { toString: () => "file:///fixture/target.txt" };
  const location = { uri, range: {start:{line:3,character:2},end:{line:3,character:7}} };
  const reads: any[] = [], opens: any[] = [], previews: any[] = [], events: string[] = [];
  const commands = new Map<string, (...args: any[]) => any>();
  const vscode = { workspace: {
    getConfiguration: (section: string, resource: unknown) => ({ get: (key: string, fallback: unknown) => {
      reads.push({section,resource,key}); return state.persistent ?? fallback;
    } }), openTextDocument: async () => ({uri}),
  } };
  const load = (file: string, dependencies: Record<string, unknown>) => {
    const compiled = ts.transpileModule(readFileSync(file,"utf8"), {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
    const module = {exports:{} as any};
    runInNewContext(compiled,{module,exports:module.exports,require:(key:string)=>{
      assert(key in dependencies, `Unexpected navigation dependency: ${key}`); return dependencies[key];
    }}); return module.exports;
  };
  const policy = load("src/projectFiles/projectFileOpenOptions.ts", {vscode});
  const navigation = load("src/commands/navigationCommands.ts", {
    "../diagnostics/logger":logging,
    vscode, "../configuration/configuration": {readConfiguration:()=>({navigationDoubleClickInterval:500})},
    "../ids":ids, "../utils/editorNavigation":{showEditorLocation:async (...args:any[])=>{opens.push(args);events.push("open");}},
    "../utils/treeLocationInteraction":{TreeLocationClickClassifier},
    "../utils/sourceLocationGuard":{assertSourceLocation:()=>{},openSourceDocument:vscode.workspace.openTextDocument},
    "../projectFiles/projectFileOpenOptions":policy,
  });
  navigation.registerNavigationCommands((key:string, callback:(...args:any[])=>unknown)=>commands.set(key,callback), {},
    {record:()=>{}}, {showLocation:async(...args:any[])=>{previews.push(args);},preserveForEditorOpen:()=>events.push("preserve")},
    {beginProgrammaticNavigation:()=>{events.push("begin");return 1;},completeProgrammaticNavigation:()=>events.push("complete"),cancelProgrammaticNavigation:()=>events.push("cancel")},
    ()=>undefined);
  const node = {location,contextValue:"projectFile",label:"target.txt"};
  return {state,uri,node,reads,opens,previews,events,policy,commands};
}

describe("Project Files persistent opening",()=>{
  it("defaults to a resource-scoped ordinary tab and reads changes on each open",()=>{
    const f=fixture();
    assert.equal(f.policy.projectFileOpenOptions(f.uri).preview,false);
    assert.equal(f.reads[0].section,"cInsight.projectFiles"); assert.equal(f.reads[0].resource,f.uri);
    f.state.persistent=false; assert.equal(f.policy.projectFileOpenOptions(f.uri).preview,true);
    f.state.persistent=true; assert.equal(f.policy.projectFileOpenOptions(f.uri).preview,false);
  });
  it("uses one atomic open and preserves the programmatic navigation guard",async()=>{
    const f=fixture();
    await f.commands.get(INTERNAL_COMMANDS.ACTIVATE_TREE_LOCATION)!(f.node,"cInsight.projectFiles","open");
    assert.equal(f.opens.length,1); assert.equal(f.opens[0][2].preview,false);
    assert.deepEqual(f.events,["preserve","begin","open","complete"]);
    f.state.persistent=false;
    await f.commands.get(INTERNAL_COMMANDS.ACTIVATE_TREE_LOCATION)!(f.node,"cInsight.projectFiles","open");
    assert.equal(f.opens[1][2].preview,true);
  });
  it("does not read the setting or open an editor for a single-click preview",async()=>{
    const f=fixture();
    await f.commands.get(INTERNAL_COMMANDS.ACTIVATE_TREE_LOCATION)!(f.node,"cInsight.projectFiles","preview");
    assert.equal(f.previews.length,1);assert.equal(f.reads.length,0);assert.equal(f.opens.length,0);
  });
  it("applies to explicit Open Location but leaves other result views unchanged",async()=>{
    const f=fixture();
    await f.commands.get(COMMANDS.OPEN_LOCATION)!(f.node);
    assert.equal(f.opens[0][2].preview,false);
    const before=f.reads.length;
    const other={...f.node,contextValue:"callHierarchyLocation"};
    await f.commands.get(INTERNAL_COMMANDS.ACTIVATE_TREE_LOCATION)!(other,"cInsight.callers","open");
    await f.commands.get(COMMANDS.OPEN_LOCATION)!(other);
    assert.equal(f.reads.length,before);assert.equal(f.opens[1][2],undefined);assert.equal(f.opens[2][2],undefined);
  });
  it("routes binary and context-menu opens through the same policy and declares the default",()=>{
    const source=readFileSync("src/projectFiles/projectFilesExplorer.ts","utf8");
    assert.match(source,/executeCommand\("vscode\.open", uri, projectFileOpenOptions\(uri\)\)/);
    assert.doesNotMatch(source,/keepEditor|enablePreview/);
    const manifest=JSON.parse(readFileSync("package.json","utf8"));
    assert.deepEqual(manifest.contributes.configuration.properties["cInsight.projectFiles.persistentOpen"],{
      type:"boolean",default:true,scope:"resource",description:"%configuration.cInsight.projectFiles.persistentOpen.description%",
    });
  });
});
