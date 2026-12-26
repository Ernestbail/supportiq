import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { workflowConfigurationSchema } from "./schema";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type ActiveWorkflowResult =
  | {
      status: "found";
      workflow: {
        id: string;
        workflowType: string;
        name: string;
        versionId: string;
        versionNumber: number;
        configuration: ReturnType<
          typeof workflowConfigurationSchema.parse
        >;
      };
    }
  | {
      status: "missing" | "disabled" | "ambiguous" | "invalid";
      workflow: null;
    };

export async function getActiveWorkflow(
  businessId: string,
  workflowType: string
): Promise<ActiveWorkflowResult> {
  if (!UUID_REGEX.test(businessId)) {
    throw new Error("A valid business ID is required.");
  }

  if (!/^[a-z][a-z0-9_]{1,49}$/.test(workflowType)) {
    throw new Error("A valid workflow type is required.");
  }

  const supabase = createAdminClient();

  const { data: definition, error: definitionError } = await supabase
    .from("business_workflows")
    .select("id, workflow_type, name, enabled")
    .eq("business_id", businessId)
    .eq("workflow_type", workflowType)
    .maybeSingle();

  if (definitionError) {
    throw new Error(
      `Could not retrieve workflow: ${definitionError.message}`
    );
  }

  if (!definition) {
    return { status: "missing", workflow: null };
  }

  if (!definition.enabled) {
    return { status: "disabled", workflow: null };
  }

  const { data: versions, error: versionsError } = await supabase
    .from("business_workflow_versions")
    .select("id, version_number, configuration")
    .eq("business_id", businessId)
    .eq("workflow_id", definition.id)
    .eq("status", "active");

  if (versionsError) {
    throw new Error(
      `Could not retrieve active workflow version: ${versionsError.message}`
    );
  }

  if (!versions || versions.length === 0) {
    return { status: "missing", workflow: null };
  }

  if (versions.length !== 1) {
    return { status: "ambiguous", workflow: null };
  }

  const version = versions[0];
  const parsed = workflowConfigurationSchema.safeParse(
    version.configuration
  );

  if (!parsed.success) {
    return { status: "invalid", workflow: null };
  }

  return {
    status: "found",
    workflow: {
      id: definition.id,
      workflowType: definition.workflow_type,
      name: definition.name,
      versionId: version.id,
      versionNumber: version.version_number,
      configuration: parsed.data,
    },
  };
}
