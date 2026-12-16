import type { l10n } from "vscode";

type Messages = Pick<typeof l10n, "t">;

export type MicrosoftProviderState =
  | "verified"
  | "ambiguous"
  | "disabled"
  | "unavailable";

export interface MicrosoftProviderStatus {
  state: MicrosoftProviderState;
  extensionInstalled: boolean;
  extensionActive: boolean;
  extensionVersion?: string;
  intelliSenseEngine: string;
  conflicts: string[];
  detail: string;
}

export interface MicrosoftProviderInputs {
  extensionInstalled: boolean;
  extensionActive: boolean;
  extensionVersion?: string;
  intelliSenseEngine: string;
  conflicts: string[];
}

export function deriveMicrosoftProviderStatus(
  l10n: Messages,
  inputs: MicrosoftProviderInputs,
): MicrosoftProviderStatus {
  if (!inputs.extensionInstalled) {
    return {
      ...inputs,
      state: "unavailable",
      detail: l10n.t("Microsoft C/C++ is not installed in this extension host."),
    };
  }
  if (inputs.intelliSenseEngine === "disabled") {
    return {
      ...inputs,
      state: "disabled",
      detail:
        l10n.t("C_Cpp.intelliSenseEngine is disabled; Microsoft language-service Providers are unavailable."),
    };
  }
  if (inputs.intelliSenseEngine !== "default") {
    return {
      ...inputs,
      state: "unavailable",
      detail: l10n.t("C_Cpp.intelliSenseEngine={value}; C Insight requires default for Microsoft semantic queries.", { value: inputs.intelliSenseEngine }),
    };
  }
  if (inputs.conflicts.length > 0) {
    return {
      ...inputs,
      state: "ambiguous",
      detail: l10n.t("Known active C/C++ Provider conflicts: {extensions}.", { extensions: inputs.conflicts.join(", ") }),
    };
  }
  return {
    ...inputs,
    state: "verified",
    detail:
      l10n.t("Microsoft C/C++ is enabled and no known competing C/C++ Provider is active."),
  };
}
