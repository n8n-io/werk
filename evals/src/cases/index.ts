import type {Case} from '../case.ts';
import loopModelNameTies from './loop-model-name-ties.ts';
import loopThreadNulBytes from './loop-thread-nul-bytes.ts';
import n8nAwsSigningHeaderTypes from './n8n-aws-signing-header-types.ts';
import n8nBlockedHostnames from './n8n-blocked-hostnames.ts';
import n8nCryptoEncryptDecrypt from './n8n-crypto-encrypt-decrypt.ts';
import n8nCryptoRawDecrypt from './n8n-crypto-raw-decrypt.ts';
import n8nExpressionMultipleEscapes from './n8n-expression-multiple-escapes.ts';
import n8nHttpWebdavMethods from './n8n-http-webdav-methods.ts';
import n8nIdnDomainAllowlist from './n8n-idn-domain-allowlist.ts';
import n8nMcpNullableParams from './n8n-mcp-nullable-params.ts';
import n8nMcpPinnedData from './n8n-mcp-pinned-data.ts';
import n8nNodeCliDottedScope from './n8n-node-cli-dotted-scope.ts';
import n8nOauth2ContentType from './n8n-oauth2-content-type.ts';
import n8nOpenrouterProviderRouting from './n8n-openrouter-provider-routing.ts';
import n8nSdkGroupDescriptions from './n8n-sdk-group-descriptions.ts';
import n8nSummarizeAverageNan from './n8n-summarize-average-nan.ts';
import werkEnableModel from './werk-enable-model.ts';
import werkModelsOnWake from './werk-models-on-wake.ts';
import werkOauthClientMetadata from './werk-oauth-client-metadata.ts';
import werkScriptBackgroundJobs from './werk-script-background-jobs.ts';

export const CASES: Case[] = [
  n8nOauth2ContentType,
  n8nIdnDomainAllowlist,
  n8nMcpNullableParams,
  n8nAwsSigningHeaderTypes,
  n8nCryptoRawDecrypt,
  n8nExpressionMultipleEscapes,
  n8nNodeCliDottedScope,
  n8nSummarizeAverageNan,
  loopModelNameTies,
  loopThreadNulBytes,
  n8nBlockedHostnames,
  n8nHttpWebdavMethods,
  n8nMcpPinnedData,
  n8nSdkGroupDescriptions,
  n8nCryptoEncryptDecrypt,
  n8nOpenrouterProviderRouting,
  werkModelsOnWake,
  werkScriptBackgroundJobs,
  werkOauthClientMetadata,
  werkEnableModel,
];

export function caseById(id: string): Case {
  const found = CASES.find(c => c.id === id);
  if (!found)
    throw new Error(
      `Unknown case "${id}". Known: ${CASES.map(c => c.id).join(', ')}.`,
    );

  return found;
}
