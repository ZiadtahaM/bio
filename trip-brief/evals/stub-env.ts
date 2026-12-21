/**
 * Imported first by the eval harness. In stub mode the model planner needs a
 * non-empty key to get past its own guard, but the transport is scripted, so
 * the value is a placeholder and never leaves this process.
 */
if (process.argv.includes('--mode=stub') && !process.env.LLM_API_KEY) {
  process.env.LLM_API_KEY = 'stub-key-not-a-credential';
}
export {};
