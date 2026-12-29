export const REVIEW_LIMITS=Object.freeze({shots:192,pixels:64000000,outputBytes:64000000,timeoutMs:180000});
export const REVIEW_VIEWS=Object.freeze({front:[Math.PI/2,Math.PI/2],side:[0,Math.PI/2],back:[-Math.PI/2,Math.PI/2],'three-quarter':[Math.PI/4,1.1],game:[Math.PI/4,.65]});
export function createReviewPlan(recipe){
 if(!Array.isArray(recipe.clips)||recipe.clips.length>32)throw Object.assign(new Error('Review clip budget exceeded'),{code:'ReviewBudget',exitCode:2});
 const shots=[],rest={clip:null,time:0},passes=['neutral','silhouette','albedo'];
 const add=shot=>shots.push({...shot,file:`shot-${String(shots.length).padStart(4,'0')}.png`});
 for(const pass of passes)for(const view of Object.keys(REVIEW_VIEWS))add({category:'views',pass,view,size:512,pose:rest,attachments:false});
 for(const size of [64,128])for(const pass of passes)add({category:'readability',pass,view:'game',size,pose:rest,attachments:false});
 const poses=[rest];
 for(const clip of recipe.clips){if(!Number.isFinite(clip.duration)||clip.duration<=0||clip.duration>60)throw Object.assign(new Error('Invalid review duration'),{code:'InvalidPose',exitCode:2});for(const fraction of [0,.25,.5,.75,1])poses.push({clip:clip.id,time:clip.duration*fraction});}
 for(const pose of poses)add({category:'motion',pass:'neutral',view:'three-quarter',size:512,pose,attachments:true});
 const pixels=shots.reduce((sum,shot)=>sum+shot.size**2,0);
 if(shots.length>REVIEW_LIMITS.shots||pixels>REVIEW_LIMITS.pixels)throw Object.assign(new Error('Review capture budget exceeded'),{code:'ReviewBudget',exitCode:2});
 return{version:'capture-review-v1',passes,views:REVIEW_VIEWS,shots,poses,pixels,limits:REVIEW_LIMITS,endpointSemantics:recipe.clips.map(clip=>({clip:clip.id,duration:clip.duration,end:clip.loop?'wraps to start':'samples final pose'}))};
}

// Focused correction compares rest silhouettes. Keep a separate plan identity
// so this evidence cannot be mistaken for the full clip matrix.
export function createShoulderPlan(recipe) {
  const plan = createReviewPlan(recipe);
  const shots = plan.shots.filter(shot =>
    (shot.category === 'views' && shot.view === 'front' && shot.pass !== 'albedo') ||
    (shot.category === 'motion' && shot.pose.clip === null));
  return {
    ...plan, version: 'shoulder-rest-v1', shots, poses: plan.poses.slice(0, 1),
    passes: ['neutral', 'silhouette'], endpointSemantics: [],
    views: { front: REVIEW_VIEWS.front, 'three-quarter': REVIEW_VIEWS['three-quarter'] },
    pixels: shots.reduce((total, shot) => total + shot.size ** 2, 0),
  };
}
