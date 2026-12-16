import {expect,it} from 'vitest';
import {hasCreateIntent,narrowCreateScope,editPathReferences,referencedCandidates,validateDiscoveredPaths,locateValidatedPaths} from '../../src/workflow/project-scope.js';
it('treats explicit filenames as metadata lookup hints only',()=>{
 expect(editPathReferences('Fix src/login.ts')).toEqual(['src/login.ts']);
 expect(editPathReferences('Fix ./src/login.ts')).toEqual(['src/login.ts']);
});
it('ignores unsafe/URL metadata hints and bounds lookup work without interpreting user intent',()=>{
 for(const path of ['../hello.sh','/tmp/hello.sh'])expect(editPathReferences('Create '+path)).toEqual([]);
 expect(editPathReferences('Use https://example.test/docs/a.ts to fix src/main.ts')).toEqual(['src/main.ts']);
 expect(editPathReferences(Array.from({length:9},(_,n)=>`a${n}.ts`).join(' '))).toHaveLength(8);
});
it('looks beyond the initial map without inventing a root-level source file',async()=>{
 const patterns:string[]=[];const paths=await referencedCandidates('Add a test for utils.ts',['src/main.ts'],async pattern=>{patterns.push(pattern);return ['deep/src/utils.ts'];});
 expect(patterns).toEqual(['**/utils.ts']);expect(paths).toEqual(['deep/src/utils.ts','src/main.ts']);expect(paths).not.toContain('utils.ts');
});
it('preserves all ambiguous matches for model scope selection',async()=>{
 expect(await referencedCandidates('Fix login.ts',['src/main.ts'],async()=>['src/login.ts','test/login.ts'])).toEqual(['src/login.ts','test/login.ts','src/main.ts']);
});
it.each(['Make main.ts handle empty input','Implement utils.ts','Write a node.js script that prints hello','Add Express.js middleware to server.ts','Explain how next.js routing works in app.ts','Create hello.sh'])('never creates paths from wording: %s',async instruction=>{
 expect(await referencedCandidates(instruction,['src/main.ts'],async()=>[])).toEqual(['src/main.ts']);
});

it('refuses existing out-of-map files before requesting their parent',async()=>{
 const reads:string[]=[];await expect(validateDiscoveredPaths(['private.ts'],['src/main.ts'],async path=>{reads.push(path);return 'file';})).rejects.toThrow(/outside/);expect(reads).toEqual(['private.ts']);
});
it('accepts new files beneath a real project root and propagates unknown IO errors',async()=>{
 expect(await validateDiscoveredPaths(['hello.sh'],[],async path=>path===''?'directory':'absent')).toEqual(['hello.sh']);
 await expect(validateDiscoveredPaths(['missing/hello.sh'],[],async()=>'absent')).rejects.toThrow(/parent/);
 await expect(validateDiscoveredPaths(['hello.sh'],[],async()=>{throw Error('permission failure');})).rejects.toThrow(/permission/);
});
it('checks runtime scope shape before any filesystem lookup',async()=>{
 let reads=0;await expect(validateDiscoveredPaths(['../outside.ts'],[],async()=>{reads++;return 'absent';})).rejects.toThrow();expect(reads).toBe(0);
});

it('replans once after a non-directory parent, preserving the user request',async()=>{
 const requests:string[]=[];const paths=await locateValidatedPaths('Create a game',['README.md'],async text=>{requests.push(text);return requests.length===1?['project/index.html']:['index.html'];},async path=>path===''?'directory':path==='project'?'file':'absent');
 expect(paths).toEqual(['index.html']);expect(requests).toHaveLength(2);expect(requests[1]).toContain('Create a game');expect(requests[1]).toContain('Never invent');
});
it('never retries unknown IO or provider errors and caps known path retries at two',async()=>{
 let calls=0;await expect(locateValidatedPaths('Create a game',[],async()=>{calls++;return ['game.html'];},async()=>{throw Error('unknown IO');})).rejects.toThrow(/unknown/);expect(calls).toBe(1);
 calls=0;await expect(locateValidatedPaths('Create a game',[],async()=>{calls++;throw Error('lost provider response');},async()=>'absent')).rejects.toThrow(/lost/);expect(calls).toBe(1);
 calls=0;await expect(locateValidatedPaths('Create a game',[],async()=>{calls++;return ['absent/game.html'];},async()=>'absent')).rejects.toThrow(/parent/);expect(calls).toBe(2);
});

it.each(['Create a tic tac toe game','make a snake game','Build a todo page','Write a python script','Generate a landing page','Add a new file for the parser','Implement a calculator app','Scaffold a CLI','Create hello.sh','Hey, create a game',"Let's create a game",'Can you make me a snake game?','I want a tic tac toe game','We need a todo app','Give me a calculator'])('recognises create intent: %s',instruction=>{expect(hasCreateIntent(instruction)).toBe(true);});
it.each(['Fix the greeting','Rename the variable in main.ts','Explain the build output','Update the README wording','Explain how to add a route','What does the new flag do?','Start the server on port 3000','Build fails, fix it','Fix the new login bug','new file: hello.sh'])('does not treat edits or questions as create requests: %s',instruction=>{expect(hasCreateIntent(instruction)).toBe(false);});
it('drops unnamed documentation only when a new non-documentation file remains',()=>{
 expect(narrowCreateScope('Create a tic tac toe game',['README.md','index.html','script.js','style.css'],['README.md'])).toEqual({paths:['index.html','script.js','style.css'],dropped:['README.md']});
 expect(narrowCreateScope('Create a tic tac toe game',['README.md','game.js','logic.js'],['README.md'])).toEqual({paths:['game.js','logic.js'],dropped:['README.md']});
 expect(narrowCreateScope('make a game',['NOTES.md','game.py'],[])).toEqual({paths:['game.py'],dropped:['NOTES.md']});
 expect(narrowCreateScope('Create a game',['a.md','LICENSE','game.html'],['a.md','LICENSE'])).toEqual({paths:['game.html'],dropped:['a.md','LICENSE']});
});
it('never fails where the old behaviour worked: documentation-only scopes pass through for approval',()=>{
 for(const paths of [['README.md'],['README.md','LICENSE'],['docs/guide.md','CHANGELOG.md'],['readme.rst','LICENSE.txt']])expect(narrowCreateScope('Create a tic tac toe game',paths,paths)).toEqual({paths,dropped:[]});
});
it('keeps documentation for doc-content requests and when only existing code remains',()=>{
 const keep:Array<[string,string[],string[]]>=[
  ['Create a tic tac toe game and document it in README.md',['README.md','index.html'],['README.md']],
  ['Add a usage section to the readme',['README.md'],['README.md']],
  ['Add installation instructions',['README.md'],['README.md']],
  ['Add usage examples for the CLI',['README.md','src/cli.ts'],['README.md','src/cli.ts']],
  ['Make the tagline shorter',['README.md'],['README.md']],
  ['Add a FAQ section',['FAQ.md'],['FAQ.md']],
  ['Add an MIT licence',['LICENSE'],['LICENSE']],
  ['Create a new blog post announcing v2',['content/posts/v2-release.md'],[]],
  ['Write a post about our launch',['_posts/2026-12-14-launch.md'],[]],
  ['Write documentation for the API',['docs/api.md','api.ts'],['api.ts']],
  ['Create CONTRIBUTING.md',['CONTRIBUTING.md'],[]],
  ['Fix the typo',['README.md'],['README.md']],
  ['Add a parser test',['README.md','src/parser.ts'],['README.md','src/parser.ts']],
  ['Create a requirements file',['requirements.txt'],[]],
 ];
 for(const [instruction,paths,candidates] of keep)expect(narrowCreateScope(instruction,paths,candidates),instruction).toEqual({paths,dropped:[]});
});
it('treats history/security/notice code files as code, not documentation',()=>{
 expect(narrowCreateScope('Create an undo feature',['src/history.ts','src/undo.ts'],['src/history.ts'])).toEqual({paths:['src/history.ts','src/undo.ts'],dropped:[]});
 expect(narrowCreateScope('Create a new settings screen',['src/security.ts','src/settings.ts'],['src/security.ts'])).toEqual({paths:['src/security.ts','src/settings.ts'],dropped:[]});
 expect(narrowCreateScope('Add a cookie banner',['src/notice.tsx','src/banner.tsx'],['src/notice.tsx'])).toEqual({paths:['src/notice.tsx','src/banner.tsx'],dropped:[]});
 expect(narrowCreateScope('Create a game',['HISTORY.txt','CHANGES','SECURITY.md','game.html'],['HISTORY.txt','CHANGES','SECURITY.md'])).toEqual({paths:['game.html'],dropped:['HISTORY.txt','CHANGES','SECURITY.md']});
});
it('accepts a planned file tree under the open project without creating directories during selection',async()=>{
 const paths=['app/model/user.py','app/model/game.py','app/server/register.py','app/server/game.py'];const seen:string[]=[];
 expect(await validateDiscoveredPaths(paths,[],async path=>{seen.push(path);return path===''?'directory':'absent';})).toEqual(paths);
 expect(seen).toContain('app/model');expect(seen).toContain('app/server');expect(seen).toContain('');
});
it('refuses a planned folder below an existing file',async()=>{await expect(validateDiscoveredPaths(['app/model/user.py'],[],async path=>path==='app'?'file':'absent')).rejects.toThrow(/parent/);});
