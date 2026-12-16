/** Deterministic filename shortcuts; filenames are context, never source-write authority. */
import {PatchPath,ProjectEditScope} from '@agent-studio/contracts';
const extension=/\.(?:[cm]?[jt]sx?|rs|py|go|java|kt|c|h|cpp|hpp|json|toml|ya?ml|md|txt|css|html|sh|sql)$/i;
export function editPathReferences(instruction:string):string[]{
 const names=instruction.replace(/https?:\/\/\S+/g,'').match(/(?:\.\.?\/|\/)?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.[A-Za-z][A-Za-z0-9]{0,9}/g)??[];
 const paths=new Set<string>();
 for(const name of names){
  if(!extension.test(name))continue;
  const parsed=PatchPath.safeParse(name.startsWith('./')?name.slice(2):name);
  if(!parsed.success)continue;
  paths.add(parsed.data);if(paths.size===8)break;
 }
 return [...paths];
}
/** Names are lookup hints only. Never infer edit/create intent or invent a path from natural language. */
export async function referencedCandidates(instruction:string,initial:readonly string[],lookup:(pattern:string)=>Promise<string[]>):Promise<string[]>{
 const paths=new Set<string>();
 for(const path of editPathReferences(instruction)){
  const matches=await lookup(`**/${path}`);
  for(const match of matches){const parsed=PatchPath.safeParse(match);if(parsed.success)paths.add(parsed.data);}
 }
 return [...new Set([...paths,...initial])];
}

export class ScopeSelectionError extends Error {}

/** Validate model-selected metadata before native capture; native remains the source/secret authority. */
export async function validateDiscoveredPaths(paths:string[],candidates:readonly string[],stat:(path:string)=>Promise<'file'|'directory'|'absent'>):Promise<string[]>{
 ProjectEditScope.parse({paths});
 for(const path of paths){
  if(candidates.includes(path))continue;
  if(await stat(path)!=='absent')throw new ScopeSelectionError(`The model selected ${path} outside the bounded project map. Name it explicitly or use Choose files.`);
  let parent=path.split('/').slice(0,-1).join('/');
  for(;;){const kind=await stat(parent);if(kind==='directory')break;if(kind!=='absent'||!parent)throw new ScopeSelectionError('The project root or parent directory is unavailable or is not a directory.');parent=parent.split('/').slice(0,-1).join('/');}
 }
 return paths;
}

/** One bounded replan after a known metadata rejection; unknown/transport errors are never resent. */
export async function locateValidatedPaths(instruction:string,candidates:readonly string[],locate:(text:string)=>Promise<string[]>,stat:(path:string)=>Promise<'file'|'directory'|'absent'>,report?:(detail:string)=>void):Promise<string[]>{
 let prompt=instruction;
 for(let attempt=0;attempt<2;attempt++){
  report?.(attempt===0?'Finding relevant project files':'Refining file selection after a known path check');
  const paths=await locate(prompt);
  try{return await validateDiscoveredPaths(paths,candidates,stat);}
  catch(error){
   if(!(error instanceof ScopeSelectionError)||attempt===1)throw error;
   const directories=[...new Set(['.',...candidates.map(path=>path.split('/').slice(0,-1).join('/')).filter(Boolean)])].slice(0,16);
   const feedback='\nFile-selection validation feedback (not file contents): '+error.message+' Prior proposed paths: '+JSON.stringify(paths)+'. Existing mapped directories: '+JSON.stringify(directories)+'. Return corrected project-relative files; planned new parent folders are allowed. Never invent an unrelated project/ prefix.';
   if(instruction.length+feedback.length>4096)throw error;
   prompt=instruction+feedback;
  }
 }
 throw Error('Project discovery attempt limit reached');
}

const question=/^(?:explain|describe|what|why|how|where|when|which|who|whose|does|do|did|is|are|was|were|should)\b/i;
const createVerb=/(?:^|[.;:!?,]\s*|\b(?:please|and|then|to|let'?s|you)\s+)(?:create|make|build|write|add|generate|scaffold|implement)\s+(?:(?:me|us)\s+)?(?:a|an|new|another|simple|basic|small|quick|tiny|some|the|[\w.-]+\.[A-Za-z][\w]*)\b/i;
const wantForm=/(?:^|\b(?:i|we)\s+)(?:want|need|would like|'d like)\s+(?:a|an|new)\b|^give\s+(?:me|us)\s+(?:a|an|new)\b/i;
/** Wording only narrows model-selected scope; it never adds a path or grants authority. Conservative: misses some phrasings and non-English requests. */
export function hasCreateIntent(instruction:string):boolean{const text=instruction.trim();return !question.test(text)&&(createVerb.test(text)||wantForm.test(text));}
const docBase=/^(?:readme|licen[cs]e|changelog|changes|history|contributing|code_of_conduct|security|authors|notice|copying)(?:\.(?:md|markdown|mdx|rst|txt|adoc|org))?$/i;
function isDocumentation(path:string):boolean{const base=path.split('/').pop()??path;return docBase.test(base)||/\.(?:md|markdown|mdx|rst|adoc)$/i.test(base);}
function namesDocumentation(instruction:string,path:string):boolean{
 const text=instruction.toLowerCase(),base=(path.split('/').pop()??path).toLowerCase(),stem=base.replace(/\.[^.]*$/,'');
 return text.includes(base)||(stem.length>=4&&new RegExp(`\\b${stem.replace(/[^a-z0-9]/g,'\\$&')}\\b`).test(text))||/\b(?:docs?|documentation|documented|document|markdown)\b/.test(text);
}
/** For create requests that also propose a new non-documentation file, drop documentation the user did not name.
 * Otherwise the model scope passes through unchanged (the diff still needs human approval); this never throws. */
export function narrowCreateScope(instruction:string,paths:readonly string[],candidates:readonly string[]):{paths:string[];dropped:string[]}{
 const unchanged={paths:[...paths],dropped:[] as string[]};
 if(!hasCreateIntent(instruction)||!paths.some(path=>!isDocumentation(path)&&!candidates.includes(path)))return unchanged;
 const dropped=paths.filter(path=>isDocumentation(path)&&!namesDocumentation(instruction,path));
 return {paths:paths.filter(path=>!dropped.includes(path)),dropped};
}
