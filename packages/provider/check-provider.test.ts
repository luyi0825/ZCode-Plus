import fs from "node:fs";
import {
  parsePersonalProviderConfigMap,
  parsePersonalModelConfigRules,
  parseZCodeBuiltinProviderConfigMap,
  parseZCodeBuiltinModelConfigRules,
  parseProviderTemplateMap,
  resolveProviderConfig,
} from "./src/index.js";

test("check volcano provider", () => {
  const cfgPath = "D:/soft-data/zocde-plus-dev/.zcode/v2/provider_config.json";
  const raw = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
  const personalProviders = parsePersonalProviderConfigMap(raw.config.providerConfigRules);
  const personalModels = parsePersonalModelConfigRules(raw.config.modelConfigRules);
  const resolution = resolveProviderConfig({
    personalProviders,
    personalModels,
    zcodeBuiltinProviders: parseZCodeBuiltinProviderConfigMap({}),
    zcodeBuiltinModelRules: parseZCodeBuiltinModelConfigRules({}),
    zcodeBuiltinProviderTemplates: parseProviderTemplateMap({}),
  });
  for (const p of resolution.providers) {
    console.log(`\n== ${p.providerId} (${p.providerName}) enabled=${p.enabled} issues=${p.providerIssues.length}`);
    if (p.providerIssues.length) console.log("  providerIssues:", JSON.stringify(p.providerIssues));
    for (const m of p.models) {
      console.log(`  model ${m.modelId}: enabled=${m.enabled} executable=${m.executable} selectable=${m.selectable} issues=${m.issues.length}`);
      if (m.issues.length) console.log("    issues:", JSON.stringify(m.issues));
    }
  }
});
