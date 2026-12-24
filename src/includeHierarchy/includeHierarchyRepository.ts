import { logger } from "../diagnostics/logger";
import * as vscode from "vscode";
import { parseIncludes } from "./includeModel";
import { IncludeResolver, ResolvedInclude } from "./includeResolver";
import {
  ReverseIncludeEdge,
  ReverseIncludeIndex,
  ReverseIndexProgress,
} from "./reverseIncludeIndex";

export type IncludeHierarchyDirection = "includes" | "includedBy";

export class IncludeHierarchyRepository {
  private readonly resolver = new IncludeResolver();
  private readonly reverse = new ReverseIncludeIndex(this.resolver);
  private readonly forwardCache = new Map<
    string,
    Promise<ResolvedInclude[]>
  >();

  forward(uri: vscode.Uri): Promise<ResolvedInclude[]> {
    const key = uri.toString();
    let request = this.forwardCache.get(key);
    const hit = !!request;
    if (!request) {
      request = this.loadForward(uri);
      request.catch(() => {
        if (this.forwardCache.get(key) === request) {
          this.forwardCache.delete(key);
        }
      });
      this.forwardCache.set(key, request);
    }
    return logger.observe("Includes", () => `cache=${hit ? "hit" : "miss"} file=${logger.file(uri.fsPath)}`, request, rows => rows.length);
  }

  incoming(
    uri: vscode.Uri,
    token?: vscode.CancellationToken,
    progress?: ReverseIndexProgress,
  ): Promise<ReverseIncludeEdge[]> {
    const built = this.reverse.isBuilt;
    return logger.observe("IncludedBy", () => `reverseBuilt=${built} file=${logger.file(uri.fsPath)}`, this.reverse.incoming(uri, token, progress), rows => rows.length);
  }

  get isReverseBuilt(): boolean {
    return this.reverse.isBuilt;
  }

  hasCachedState(uri: vscode.Uri): boolean {
    return this.forwardCache.has(uri.toString()) || this.reverse.isActive;
  }

  get wasReverseTruncated(): boolean {
    return this.reverse.wasTruncated;
  }

  async update(uri: vscode.Uri, source: string): Promise<void> {
    this.forwardCache.delete(uri.toString());
    await this.reverse.update(uri, source);
  }

  remove(uri: vscode.Uri): void {
    this.forwardCache.delete(uri.toString());
    this.reverse.remove(uri);
  }

  invalidate(): void {
    this.forwardCache.clear();
    this.resolver.invalidate();
    this.reverse.invalidate();
  }

  private async loadForward(uri: vscode.Uri): Promise<ResolvedInclude[]> {
    const document = await vscode.workspace.openTextDocument(uri);
    return Promise.all(
      parseIncludes(document.getText()).map((directive) =>
        this.resolver.resolve(uri, directive),
      ),
    );
  }
}
