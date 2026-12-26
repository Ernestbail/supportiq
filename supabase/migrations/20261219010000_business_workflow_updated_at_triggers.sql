CREATE TRIGGER business_workflows_updated_at
BEFORE UPDATE ON public.business_workflows
FOR EACH ROW
EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER business_workflow_versions_updated_at
BEFORE UPDATE ON public.business_workflow_versions
FOR EACH ROW
EXECUTE FUNCTION public.set_updated_at();
