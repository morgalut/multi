import {it,expect} from 'vitest';
import {extendReviewScope} from '../../src/comments/feedback.js';
it('retains original scope and accepts explicitly selected new project destinations',()=>{
 expect(extendReviewScope(['mor.py'],'game.py, /project/render.py','/project')).toEqual(['mor.py','game.py','render.py']);
 expect(extendReviewScope(['mor.py'],'mor.py','/project')).toEqual(['mor.py']);
});
it.each(['/outside/game.py','../game.py','/project-other/game.py'])('refuses outside correction destination %s',path=>{expect(()=>extendReviewScope(['mor.py'],path,'/project')).toThrow();});
it('does not silently drop files to fit the eight-file scope',()=>{expect(()=>extendReviewScope(['mor.py'],Array.from({length:8},(_,i)=>`file${i}.py`).join(','),'/project')).toThrow();});
