import {path} from './config.mjs';

// Text shown to the user for each machine-readable reason. Nothing here quotes page
// content, step text, fixture values, query strings, other origins or raw browser errors.
const STEP_REASONS=Object.freeze({
  'text-not-found':'the expected visible text did not appear within 5 seconds',
  'ambiguous-selector':'the selector matches more than one element',
  'option-not-found':'the select has no option with that value',
  'element-unavailable':'the element was not found or could not be used within 5 seconds',
  'step-error':'the step could not run; check that the selector is valid CSS'
});
const STAGES=Object.freeze({
  browser:'Chromium could not start; run "npx playwright install chromium"',
  setup:'the browser page or its video recorder could not start; reinstall with "npx playwright install chromium"',
  load:'the page did not finish loading',
  finish:'the steps passed, but the final checks failed',
  encode:'the recording is missing or could not be encoded; check that ffmpeg is on PATH and reinstall with "npx playwright install chromium"'
});
const REQUEST_REASONS=Object.freeze({
  undeclared:'not declared in assets or fixtures',
  query:'query strings and fragments are not supported',
  'other-origin':'goes to another origin',
  'asset-status':'did not return HTTP 200',
  'asset-failed':'could not be captured within the size, type and time limits',
  'not-in-bundle':'missing from the bundle',
  websocket:'WebSockets are not supported',
  invalid:'unsupported URL'
});
export const MAX_REQUESTS=20;

export class JourneyError extends Error {
  constructor(diagnostic) {super(summarize(diagnostic));this.name='JourneyError';this.diagnostic=diagnostic;}
}
/** Describe a refused request. Only a literal same-origin path is kept; everything else is withheld. */
export function blockedRequest(reason,{method,url,origin,status}={}) {
  const entry={reason,...(method?{method}:{})};
  if(url&&url.origin===origin){try{entry.path=path(url.pathname);}catch{entry.pathWithheld=true;}}
  else if(url)entry.pathWithheld=true;
  if(Number.isInteger(status))entry.status=status;
  return entry;
}
export function stepReason(error) {
  const message=String(error?.message??'');
  if(message.includes('strict mode violation'))return 'ambiguous-selector';
  if(message.includes('did not find some options'))return 'option-not-found';
  return error?.name==='TimeoutError'?'element-unavailable':'step-error';
}
/** Combine what stopped the journey with every refused request, without repeats. */
export function diagnose({stage,step,reason,requests=[],scriptErrors=0,unusedAssets=[]}) {
  const unique=[...new Map(requests.map(r=>[JSON.stringify(r),r])).values()];
  return {stage,...(step?{step}:{}),...(reason?{reason}:{}),...(unique.length?{blockedRequests:unique.slice(0,MAX_REQUESTS),blockedRequestCount:unique.length}:{}),...(scriptErrors?{scriptErrors}:{}),...(unusedAssets.length?{unusedAssets}:{})};
}
function describe(r) {
  const target=[r.method,r.path??(r.pathWithheld?'(address withheld)':'')].filter(Boolean).join(' ');
  return `${target?target+': ':''}${REQUEST_REASONS[r.reason]}${r.status?` (got ${r.status})`:''}`;
}
export function summarize(d) {
  const lines=[d.stage==='step'?`Stopped at step ${d.step.number} of ${d.step.total} (${d.step.action}): ${STEP_REASONS[d.reason]}.`:`Stopped: ${STAGES[d.stage]}.`];
  if(d.blockedRequests){
    lines.push('Blocked requests:',...d.blockedRequests.map(r=>'  '+describe(r)));
    if(d.blockedRequestCount>d.blockedRequests.length)lines.push(`  and ${d.blockedRequestCount-d.blockedRequests.length} more`);
  }
  if(d.scriptErrors)lines.push(`The application raised ${d.scriptErrors} uncaught script error${d.scriptErrors===1?'':'s'}; open it in a browser console to see them.`);
  if(d.unusedAssets)lines.push('Declared assets the journey never requested: '+d.unusedAssets.join(', '));
  return lines.join('\n');
}
