// Native disclosures keep their semantics while animating their occupied space.
const disclosureAnimations=new WeakMap(),directoryAnimations=new Map();
function prefersReducedMotion(){return matchMedia('(prefers-reduced-motion: reduce)').matches;}
function animateDisclosure(detail,open){
 const from=detail.getBoundingClientRect().height;
 disclosureAnimations.get(detail)?.cancel();
 if(prefersReducedMotion()){detail.open=open;detail.style.removeProperty('overflow');return;}
 detail.open=true;
 const style=getComputedStyle(detail),edges=['paddingTop','paddingBottom','borderTopWidth','borderBottomWidth'].reduce((sum,key)=>sum+(parseFloat(style[key])||0),0);
 const to=open?detail.scrollHeight+(parseFloat(style.borderTopWidth)||0)+(parseFloat(style.borderBottomWidth)||0):detail.querySelector(':scope > summary').getBoundingClientRect().height+edges;
 detail.style.overflow='hidden';
 const animation=detail.animate([{height:from+'px'},{height:to+'px'}],{duration:200,easing:'cubic-bezier(.2,.8,.2,1)'});
 disclosureAnimations.set(detail,animation);detail.dataset.motionTarget=String(open);
 animation.onfinish=()=>{detail.open=open;detail.style.removeProperty('overflow');delete detail.dataset.motionTarget;disclosureAnimations.delete(detail);};
}
document.addEventListener('click',event=>{
 const summary=event.target.closest('summary');if(!summary||summary.parentElement.tagName!=='DETAILS')return;
 if(event.target.closest('button,input,a,select,textarea'))return;
 const detail=summary.parentElement;event.preventDefault();
 const currentlyOpen=detail.dataset.motionTarget!==undefined?detail.dataset.motionTarget==='true':detail.open;
 animateDisclosure(detail,!currentlyOpen);
});
function bindDisclosureMotion(){
 // Used after workspace rendering; cancel detached animations without retaining nodes.
 for(const [path,animation] of directoryAnimations){if(!animation.effect?.target?.isConnected){animation.cancel();directoryAnimations.delete(path);}}
}
function directoryToggle(path){
 if(!directoryTree().includes(path))return;
 directoryAnimations.get(path)?.cancel();directoryAnimations.delete(path);
 const expanded=directoryExpanded(path);
 const node=()=>[...document.querySelectorAll('.directory-chevron')].find(b=>b.getAttribute('aria-label')===(expanded?'收起':'展开')+' '+path)?.closest('.directory-item')?.querySelector(':scope > .directory-children');
 const children=node();
 S.directoryExpanded[path]=!expanded;
 if(prefersReducedMotion()){shell();return;}
 if(expanded&&children){
  children.style.overflow='hidden';const animation=children.animate([{height:children.getBoundingClientRect().height+'px',opacity:1},{height:'0px',opacity:0}],{duration:180,easing:'ease-out'});
  directoryAnimations.set(path,animation);animation.onfinish=()=>{directoryAnimations.delete(path);shell();};
 }else{
  shell();const target=[...document.querySelectorAll('.directory-chevron')].find(b=>b.getAttribute('aria-label')==='收起 '+path)?.closest('.directory-item')?.querySelector(':scope > .directory-children');
  if(!target)return;target.style.overflow='hidden';const animation=target.animate([{height:'0px',opacity:0},{height:target.scrollHeight+'px',opacity:1}],{duration:200,easing:'ease-out'});
  directoryAnimations.set(path,animation);animation.onfinish=()=>{target.style.removeProperty('overflow');directoryAnimations.delete(path);};
 }
}
let historyMotion=null;
function agentToggleHistory(){
 historyMotion?.cancel();historyMotion=null;
 const state=agentState(),closing=state.historyOpen,old=document.querySelector('#app .agent-history');
 state.historyOpen=!closing;
 if(prefersReducedMotion()){shell();return;}
 if(closing&&old){
  old.style.overflow='hidden';historyMotion=old.animate([{maxHeight:old.getBoundingClientRect().height+'px',opacity:1,paddingTop:'8px',paddingBottom:'8px'},{maxHeight:'0px',opacity:0,paddingTop:'0px',paddingBottom:'0px'}],{duration:180,easing:'ease-out'});
  historyMotion.onfinish=()=>{historyMotion=null;shell();};
 }else{
  shell();const node=document.querySelector('#app .agent-history');if(!node)return;
  historyMotion=node.animate([{maxHeight:'0px',opacity:0},{maxHeight:node.getBoundingClientRect().height+'px',opacity:1}],{duration:200,easing:'ease-out'});historyMotion.onfinish=()=>{historyMotion=null;};
 }
}
