// Ported Xenomorph XX-121 procedural rig, skeleton, IK, geometry and
// animations from models/xenomorph.html — the standalone WebGL specimen viewer.
// Here the same skeletal data, mesh builders and pose system are wrapped in a
// THREE.js rig so the single Hull Punch enemy can use this exact model.
import * as THREE from '../vendor/three.module.js';

/* ============================================================
   MATH
   ============================================================ */
const TAU = Math.PI * 2;
const clamp = (x,a,b)=> x<a?a:(x>b?b:x);
const mix = (a,b,t)=> a+(b-a)*t;
const sstep = (a,b,x)=>{ const t=clamp((x-a)/(b-a),0,1); return t*t*(3-2*t); };

const V = {
  add:(a,b)=>[a[0]+b[0],a[1]+b[1],a[2]+b[2]],
  sub:(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]],
  mul:(a,s)=>[a[0]*s,a[1]*s,a[2]*s],
  dot:(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2],
  cross:(a,b)=>[a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]],
  len:(a)=>Math.hypot(a[0],a[1],a[2]),
  norm:(a)=>{ const l=Math.hypot(a[0],a[1],a[2]); return l>1e-9?[a[0]/l,a[1]/l,a[2]/l]:[0,1,0]; },
  lerp:(a,b,t)=>[mix(a[0],b[0],t),mix(a[1],b[1],t),mix(a[2],b[2],t)],
  madd:(a,b,s)=>[a[0]+b[0]*s,a[1]+b[1]*s,a[2]+b[2]*s]
};

const Q = {
  id:[0,0,0,1],
  mul:(a,b)=>{
    const ax=a[0],ay=a[1],az=a[2],aw=a[3], bx=b[0],by=b[1],bz=b[2],bw=b[3];
    return [ aw*bx+ax*bw+ay*bz-az*by, aw*by-ax*bz+ay*bw+az*bx, aw*bz+ax*by-ay*bx+az*bw, aw*bw-ax*bx-ay*by-az*bz ];
  },
  inv:(q)=>[-q[0],-q[1],-q[2],q[3]],
  qx:(a)=>{ const s=Math.sin(a/2),c=Math.cos(a/2); return [s,0,0,c]; },
  qy:(a)=>{ const s=Math.sin(a/2),c=Math.cos(a/2); return [0,s,0,c]; },
  qz:(a)=>{ const s=Math.sin(a/2),c=Math.cos(a/2); return [0,0,s,c]; },
  rot:(q,v)=>{
    const x=q[0],y=q[1],z=q[2],w=q[3];
    const cx=y*v[2]-z*v[1], cy=z*v[0]-x*v[2], cz=x*v[1]-y*v[0];
    const ccx=y*cz-z*cy, ccy=z*cx-x*cz, ccz=x*cy-y*cx;
    return [v[0]+2*(w*cx+ccx), v[1]+2*(w*cy+ccy), v[2]+2*(w*cz+ccz)];
  },
  basis:(ydir,zhint)=>{
    const y=V.norm(ydir);
    let x=V.cross(y,zhint);
    if(V.len(x)<0.08){ x=V.cross(y,[0,0,1]); if(V.len(x)<0.08) x=V.cross(y,[1,0,0]); }
    x=V.norm(x); const z=V.cross(x,y);
    const r00=x[0],r10=x[1],r20=x[2], r01=y[0],r11=y[1],r21=y[2], r02=z[0],r12=z[1],r22=z[2];
    const tr=r00+r11+r22; let S;
    if(tr>0){ S=Math.sqrt(tr+1)*2; return [(r21-r12)/S,(r02-r20)/S,(r10-r01)/S,0.25*S]; }
    if(r00>r11 && r00>r22){ S=Math.sqrt(1+r00-r11-r22)*2; return [0.25*S,(r01+r10)/S,(r02+r20)/S,(r21-r12)/S]; }
    if(r11>r22){ S=Math.sqrt(1+r11-r00-r22)*2; return [(r01+r10)/S,0.25*S,(r12+r21)/S,(r02-r20)/S]; }
    S=Math.sqrt(1+r22-r00-r11)*2; return [(r02+r20)/S,(r12+r21)/S,0.25*S,(r10-r01)/S];
  },
  nlerp:(a,b,t)=>{
    const k=(a[0]*b[0]+a[1]*b[1]+a[2]*b[2]+a[3]*b[3])<0?-1:1;
    const x=a[0]+(b[0]*k-a[0])*t,y=a[1]+(b[1]*k-a[1])*t,z=a[2]+(b[2]*k-a[2])*t,w=a[3]+(b[3]*k-a[3])*t;
    const l=Math.hypot(x,y,z,w)||1;return[x/l,y/l,z/l,w/l];
  },
  toM4:(q,pos)=>{
    const x=q[0],y=q[1],z=q[2],w=q[3];
    const x2=x+x,y2=y+y,z2=z+z, xx=x*x2,yy=y*y2,zz=z*z2, xy=x*y2,xz=x*z2,yz=y*z2, wx=w*x2,wy=w*y2,wz=w*z2;
    const m00=1-(yy+zz), m01=xy-wz, m02=xz+wy;
    const m10=xy+wz, m11=1-(xx+zz), m12=yz-wx;
    const m20=xz-wy, m21=yz+wx, m22=1-(xx+yy);
    return [m00,m10,m20,0, m01,m11,m21,0, m02,m12,m22,0, pos[0],pos[1],pos[2],1];
  }
};

const M4 = {
  identity:()=>[1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1],
  mul:(a,b)=>{
    const o=new Array(16);
    for(let c=0;c<4;c++) for(let r=0;r<4;r++){
      o[c*4+r]=a[r]*b[c*4]+a[4+r]*b[c*4+1]+a[8+r]*b[c*4+2]+a[12+r]*b[c*4+3];
    }
    return o;
  },
  point:(m,p)=>[
    m[0]*p[0]+m[4]*p[1]+m[8]*p[2]+m[12],
    m[1]*p[0]+m[5]*p[1]+m[9]*p[2]+m[13],
    m[2]*p[0]+m[6]*p[1]+m[10]*p[2]+m[14]
  ],
  perspective:(fovy,aspect,near,far)=>{
    const f=1/Math.tan(fovy/2), nf=1/(near-far);
    return [f/aspect,0,0,0, 0,f,0,0, 0,0,(far+near)*nf,-1, 0,0,2*far*near*nf,0];
  },
  lookAt:(eye,target,up)=>{
    const z=V.norm(V.sub(eye,target));
    const x=V.norm(V.cross(up,z));
    const y=V.cross(z,x);
    return [x[0],y[0],z[0],0, x[1],y[1],z[1],0, x[2],y[2],z[2],0,
      -V.dot(x,eye),-V.dot(y,eye),-V.dot(z,eye),1];
  },
  scaled:(m,s)=>[m[0]*s,m[1]*s,m[2]*s,0, m[4]*s,m[5]*s,m[6]*s,0, m[8]*s,m[9]*s,m[10]*s,0, m[12],m[13],m[14],1]
};

  /* ============================================================
     GEOMETRY BUILDERS
     ============================================================ */
  function finishGeometry(pos, shade, idx){
    const n=pos.length/3; const nrm=new Float32Array(pos.length);
    for(let t=0;t<idx.length;t+=3){
      const i0=idx[t], i1=idx[t+1], i2=idx[t+2];
      const ax=pos[i1*3]-pos[i0*3], ay=pos[i1*3+1]-pos[i0*3+1], az=pos[i1*3+2]-pos[i0*3+2];
      const bx=pos[i2*3]-pos[i0*3], by=pos[i2*3+1]-pos[i0*3+1], bz=pos[i2*3+2]-pos[i0*3+2];
      const nx=ay*bz-az*by, ny=az*bx-ax*bz, nz=ax*by-ay*bx;
      nrm[i0*3]+=nx; nrm[i0*3+1]+=ny; nrm[i0*3+2]+=nz;
      nrm[i1*3]+=nx; nrm[i1*3+1]+=ny; nrm[i1*3+2]+=nz;
      nrm[i2*3]+=nx; nrm[i2*3+1]+=ny; nrm[i2*3+2]+=nz;
    }
    for(let i=0;i<n;i++){
      const x=nrm[i*3], y=nrm[i*3+1], z=nrm[i*3+2]; const l=Math.hypot(x,y,z);
      if(l<1e-10){ nrm[i*3]=0; nrm[i*3+1]=1; nrm[i*3+2]=0; }
      else { nrm[i*3]=x/l; nrm[i*3+1]=y/l; nrm[i*3+2]=z/l; }
    }
    return { pos:new Float32Array(pos), nrm, shade:new Float32Array(shade), idx:new Uint16Array(idx), count:idx.length };
  }

  function buildSurface(R,K,fn,opts){
    opts=opts||{};
    const capStart=opts.capStart!==false, capEnd=opts.capEnd!==false;
    const pos=[], sh=[], idx=[];
    for(let j=0;j<R;j++) for(let k=0;k<K;k++){
      const d=fn(j,k); pos.push(d[0],d[1],d[2]); sh.push(d[3]===undefined?1:d[3]);
    }
    for(let j=0;j<R-1;j++) for(let k=0;k<K;k++){
      const k2=(k+1)%K;
      const a=j*K+k, b=(j+1)*K+k, c=j*K+k2, d=(j+1)*K+k2;
      idx.push(a,b,c, b,d,c);
    }
    if(capStart){
      let sx=0,sy=0,sz=0,ss=0; for(let k=0;k<K;k++){ sx+=pos[k*3]; sy+=pos[k*3+1]; sz+=pos[k*3+2]; ss+=sh[k]; }
      const ci=pos.length/3; pos.push(sx/K,sy/K,sz/K); sh.push(ss/K);
      for(let k=0;k<K;k++){ const k2=(k+1)%K; idx.push(ci,k,k2); }
    }
    if(capEnd){
      const base=(R-1)*K; let sx=0,sy=0,sz=0,ss=0;
      for(let k=0;k<K;k++){ sx+=pos[(base+k)*3]; sy+=pos[(base+k)*3+1]; sz+=pos[(base+k)*3+2]; ss+=sh[base+k]; }
      const ci=pos.length/3; pos.push(sx/K,sy/K,sz/K); sh.push(ss/K);
      for(let k=0;k<K;k++){ const k2=(k+1)%K; idx.push(ci,base+k2,base+k); }
    }
    return finishGeometry(pos,sh,idx);
  }

  function loftY(o){
    const R=o.R||12, K=o.K||12, y0=o.y0??0, y1=o.y1??(y0+(o.len??0.2));
    const rFn=o.r||null;
    const getRx=typeof o.rx==='function'?o.rx:(typeof o.rx==='number'?()=>o.rx:(rFn||(()=>0.1)));
    const getRz=typeof o.rz==='function'?o.rz:(typeof o.rz==='number'?()=>o.rz:(rFn?(o.rzMul?((t,th)=>rFn(t,th)*o.rzMul):rFn):(()=>0.1)));
    const getCx=typeof o.cx==='function'?o.cx:(o.cx?()=>o.cx:()=>0);
    const getCz=typeof o.cz==='function'?o.cz:(o.cz?()=>o.cz:()=>0);
    const getSh=typeof o.shade==='function'?o.shade:(o.shade!==undefined?()=>o.shade:()=>1);
    return buildSurface(R,K,(j,k)=>{
      const t=j/(R-1), th=k/K*TAU, cs=Math.cos(th), sn=Math.sin(th);
      const rx=getRx(t,th), rz=getRz(t,th), cx=getCx(t,th), cz=getCz(t,th);
      return [cx+cs*rx, y0+(y1-y0)*t, cz+sn*rz, getSh(t,th)];
    }, {capStart:o.capStart!==false, capEnd:o.capEnd!==false});
  }

  function ellipsoid(cx,cy,cz,rx,ry,rz,o){
    o=o||{};
    const R=o.R||10, K=o.K||16, rib=o.rib||0, ribFreq=o.ribFreq||3, phase=o.phase||0, strand=o.strand||0, strandFreq=o.strandFreq||3, twist=o.twist||0;
    return buildSurface(R,K,(j,k)=>{
      const t=j/(R-1), th=k/K*TAU, phi=-Math.PI/2+t*Math.PI;
      const cp=Math.cos(phi), sp=Math.sin(phi);
      const rv=rib?Math.cos(t*TAU*ribFreq+phase):0;
      const sv=strand?Math.cos(strandFreq*th+twist*t*TAU):0;
      const m=1+rib*rv+strand*sv;
      const x=cx+cp*Math.cos(th)*rx*m, y=cy+sp*ry*(1+rib*rv*0.7), z=cz+cp*Math.sin(th)*rz*m;
      const sh=rib?0.60+0.40*clamp(0.55+0.55*rv+0.28*sv,0,1):1;
      return [x,y,z,sh];
    },{capStart:false,capEnd:false});
  }

  function catmull(p0,p1,p2,p3,t){
    const t2=t*t,t3=t2*t;
    return 0.5*((2*p1)+(-p0+p2)*t+(2*p0-5*p1+4*p2-p3)*t2+(-p0+3*p1-3*p2+p3)*t3);
  }
  function sampleSpline(pts,R){
    const n=pts.length, out=[];
    for(let j=0;j<R;j++){
      const u=(j/(R-1))*(n-1); let i=Math.min(Math.floor(u),n-2); const t=u-i;
      const p0=pts[Math.max(i-1,0)], p1=pts[i], p2=pts[i+1], p3=pts[Math.min(i+2,n-1)];
      out.push([catmull(p0[0],p1[0],p2[0],p3[0],t),catmull(p0[1],p1[1],p2[1],p3[1],t),catmull(p0[2],p1[2],p2[2],p3[2],t)]);
    }
    return out;
  }
  // sweep along a spline. points are control pts; radii = number, array, or fn(t)
  function sweep(ctrl, radii, o){
    o=o||{};
    const R=o.R||Math.max(ctrl.length*2,8), K=o.K||10, ref=o.ref||[0,0,1];
    const pts=sampleSpline(ctrl,R);
    const frames=[];
    for(let j=0;j<R;j++){
      const p0=pts[Math.max(j-1,0)], p1=pts[Math.min(j+1,R-1)];
      let T=V.norm(V.sub(p1,p0));
      let U=V.cross(T,ref);
      if(V.len(U)<0.06){ U=V.cross(T,[1,0,0]); if(V.len(U)<0.06) U=V.cross(T,[0,1,0]); }
      U=V.norm(U); const Vv=V.cross(U,T);
      frames.push({c:pts[j],U,V:Vv});
    }
    const getR=(t)=>{
      if(typeof radii==='function') return radii(t);
      if(Array.isArray(radii)){ const u=t*(radii.length-1), i=Math.min(Math.floor(u),radii.length-2); return mix(radii[i],radii[i+1],u-i); }
      return radii;
    };
    const p=o.power||1, rxMul=o.rxMul??1, rzMul=o.rzMul??1;
    return buildSurface(R,K,(j,k)=>{
      const t=j/(R-1), th=k/K*TAU, fr=frames[j];
      const cs=Math.cos(th), sn=Math.sin(th);
      const cc=Math.sign(cs)*Math.pow(Math.abs(cs),p), ss=Math.sign(sn)*Math.pow(Math.abs(sn),p);
      const r=getR(t), rx=r*rxMul, rz=r*rzMul;
      const x=fr.c[0]+fr.U[0]*cc*rx+fr.V[0]*ss*rz;
      const y=fr.c[1]+fr.U[1]*cc*rx+fr.V[1]*ss*rz;
      const z=fr.c[2]+fr.U[2]*cc*rx+fr.V[2]*ss*rz;
      const sh=o.shade? (typeof o.shade==='function'?o.shade(t,th):o.shade):1;
      return [x,y,z,sh];
    },{capStart:o.capStart!==false,capEnd:o.capEnd!==false});
  }

  function sampleTable(xs,ys,x){
    if(x<=xs[0]) return ys[0]; if(x>=xs[xs.length-1]) return ys[ys.length-1];
    for(let i=0;i<xs.length-1;i++) if(x<=xs[i+1]){ const t=(x-xs[i])/(xs[i+1]-xs[i]); const s=t*t*(3-2*t); return mix(ys[i],ys[i+1],s); }
    return ys[ys.length-1];
  }


  const BASE_ROOT=[0,1.06,0];
  const boneDefs=[]; const B={};
  function addBone(name,parent,localPos,localRestQ,length,type){
    const idx=boneDefs.length;
    const pIdx=parent?B[parent]:-1;
    const restPos=pIdx<0?localPos.slice():V.add(boneDefs[pIdx].restPos, Q.rot(boneDefs[pIdx].restQ, localPos));
    const restQ=pIdx<0?localRestQ.slice():Q.mul(boneDefs[pIdx].restQ, localRestQ);
    boneDefs.push({name,index:idx,parent:pIdx,localPos:localPos.slice(),localRestQ:localRestQ.slice(),restPos,restQ,length,type});
    B[name]=idx;
    return idx;
  }

  const IDQ=Q.id;
  addBone('root',null,BASE_ROOT,IDQ,0.30,'root');
  addBone('spine1','root',[0,0.05,0.01],IDQ,0.23,'spine');
  addBone('spine2','spine1',[0,0.22,0.01],IDQ,0.25,'spine');
  addBone('chest','spine2',[0,0.24,0.03],IDQ,0.30,'spine');
  const NECK_LEN=0.24;
  const neckRestQ=Q.basis([0,1,0.25],[0,0,1]);
  addBone('neck','chest',[0,0.29,0.08],neckRestQ,NECK_LEN,'spine');
  const headRestQ=Q.basis([0,0.20,1.0],[0,1,0]);
  addBone('head','neck',[0,NECK_LEN,0],Q.mul(Q.inv(neckRestQ),headRestQ),0.80,'head');
  // jaw hinges at the skull underside/cheek (skull bottom is at z~+0.03 in head space),
  // angled slightly down from the snout so it stays attached and nestles under the maxilla
  const jawRestQ=Q.basis([0,0.04,1.0],[0,1,0]);
  addBone('jaw','head',[0,0.345,0.015],Q.mul(Q.inv(headRestQ),jawRestQ),0.50,'head');
  addBone('innerJaw','head',[0,-0.10,0.025],IDQ,0.30,'head');

  // dorsal tubes (inner 0, outer 1)
  const TUBE_DEFS=[
    {name:'tubeL0',side:-1,local:[-0.12,0.25,-0.10],dir:[-0.22,0.92,-0.34],len:0.49,outer:0},
    {name:'tubeL1',side:-1,local:[-0.27,0.16,-0.095],dir:[-0.52,0.76,-0.40],len:0.59,outer:1},
    {name:'tubeR0',side: 1,local:[ 0.12,0.25,-0.10],dir:[ 0.22,0.92,-0.34],len:0.53,outer:0},
    {name:'tubeR1',side: 1,local:[ 0.27,0.16,-0.095],dir:[ 0.52,0.76,-0.40],len:0.64,outer:1}
  ];
  TUBE_DEFS.forEach(t=>{
    const qw=Q.basis(t.dir,[0,0,1]);
    addBone(t.name,'chest',t.local,Q.mul(Q.inv(boneDefs[B.chest].restQ),qw),t.len,'tube');
  });

  const DIGITS=[
    {base:[-0.070,0.185,0.022], dir:[-0.38,1,0.16], l1:0.095, l2:0.125, r:0.027, claw:0.115},
    {base:[-0.022,0.195,0.032], dir:[-0.10,1,0.22], l1:0.105, l2:0.140, r:0.029, claw:0.135},
    {base:[ 0.030,0.190,0.020], dir:[ 0.16,1,0.10], l1:0.095, l2:0.125, r:0.027, claw:0.120},
    {base:[ 0.072,0.120,-0.012],dir:[ 0.72,0.72,-0.18],l1:0.075, l2:0.090, r:0.025, claw:0.090}
  ];
  const SIDES=[{s:-1,n:'L'},{s:1,n:'R'}];
  const L1=0.50, L2=0.54, HAND_LEN=0.20;
  const THIGH_L=0.50, SHIN_L=0.54, FOOT_L=0.26, TOE_L=0.17;
  const handRestQ={};
  const chestRestQ=boneDefs[B.chest].restQ;
  SIDES.forEach(({s,n})=>{
    const qU=Q.basis([s*0.48,-1.0,0.08],[0,0,1]);
    addBone('upperArm'+n,'chest',[s*0.34,0.20,0.02],Q.mul(Q.inv(chestRestQ),qU),L1,'arm');
    const qF=Q.basis([s*0.12,-1.0,0.38],[0,0,1]);
    addBone('forearm'+n,'upperArm'+n,[0,L1,0],Q.mul(Q.inv(qU),qF),L2,'arm');
    const qH=Q.basis([s*0.08,-1.0,0.50],[0,0,1]);
    addBone('hand'+n,'forearm'+n,[0,L2,0],Q.mul(Q.inv(qF),qH),HAND_LEN,'hand');
    handRestQ[n]=qH;
    DIGITS.forEach((d,i)=>{
      const qd=Q.basis(d.dir,[0,0,1]);
      addBone('f'+n+i+'a','hand'+n,d.base,qd,d.l1,'finger');
      addBone('f'+n+i+'b','f'+n+i+'a',[0,d.l1,0],IDQ,d.l2,'finger');
    });
    const qT=Q.basis([s*0.16,-1.0,0.04],[0,0,1]);
    addBone('thigh'+n,'root',[s*0.185,-0.035,0.005],qT,THIGH_L,'leg');
    const qS=Q.basis([s*0.03,-1.0,0.02],[0,0,1]);
    addBone('shin'+n,'thigh'+n,[0,THIGH_L,0],Q.mul(Q.inv(qT),qS),SHIN_L,'leg');
    const qFootW=Q.basis([s*0.10,0,1.0],[0,1,0]);
    addBone('foot'+n,'shin'+n,[0,SHIN_L,0],Q.mul(Q.inv(qS),qFootW),FOOT_L,'leg');
    const qToeRel=Q.basis([0,1,-0.18],[0,0.18,1]);
    addBone('toe'+n,'foot'+n,[0,0.235,-0.015],qToeRel,TOE_L,'leg');
  });

  // tail
  const TAIL_N=10, TAIL_SEG=0.17, TAIL_BLADE=0.40;
  const TAIL_DIRS=[
    [0.10,-0.30,-0.95],[0.18,-0.35,-0.92],[0.35,-0.25,-0.90],[0.55,-0.10,-0.82],[0.75,0.05,-0.65],
    [0.85,0.20,-0.45],[0.80,0.40,-0.25],[0.60,0.65,-0.08],[0.35,0.85,0.05],[0.15,0.95,0.15],[-0.05,0.90,0.42]
  ];
  let prevTailQ=boneDefs[B.root].restQ;
  TAIL_DIRS.forEach((d,i)=>{
    const qw=Q.basis(d,Math.abs(d[1])<0.84?[0,1,0]:[1,0,0]);
    const name=i<TAIL_N?'tail'+i:'tailBlade';
    addBone(name,i===0?'root':(i<TAIL_N?'tail'+(i-1):'tail'+(TAIL_N-1)),i===0?[0,-0.01,-0.16]:[0,TAIL_SEG,0],Q.mul(Q.inv(prevTailQ),qw),i<TAIL_N?TAIL_SEG:TAIL_BLADE,'tail');
    prevTailQ=qw;
  });
  const NB=boneDefs.length;

// ---------------- anatomy / mesh buckets ----------------
let parts = [];
function addPart(geo, boneName, matKey) {
  parts.push({ geo, bone: B[boneName], mat: matKey });
}

  function buildMeshes(){
    /* ---------- pelvis / root ---------- */
    addPart(ellipsoid(0,0.035,0.012,0.196,0.162,0.156,{R:12,K:20,rib:0.055,ribFreq:3,strand:0.035,strandFreq:3,phase:0.4}),'root','chitin');
    SIDES.forEach(({s,n})=>{
      addPart(ellipsoid(s*0.185,-0.035,0.005,0.088,0.097,0.088,{R:9,K:14,rib:0.07,ribFreq:2,strand:0.04,strandFreq:3}),'root','chitin');
      // hip fins
      addPart(sweep([[s*0.195,0.125,-0.055],[s*0.285,0.105,-0.12],[s*0.34,0.035,-0.175]], [0.048,0.042,0.003], {R:10,K:8,ref:[0,1,0],rxMul:1,rzMul:0.42,shade:0.92}),'root','dark');
      addPart(sweep([[s*0.12,0.13,-0.11],[s*0.17,0.075,-0.20],[s*0.17,0.005,-0.27]], [0.036,0.03,0.003], {R:9,K:8,ref:[1,0,0],rzMul:0.5,shade:0.95}),'root','chitin');
    });
    // pelvic keel
    addPart(sweep([[0,-0.065,0.115],[0,-0.145,0.168],[0,-0.205,0.162]], [0.05,0.04,0.003], {R:10,K:10,ref:[1,0,0],rxMul:0.55,rzMul:1.15,shade:0.95}),'root','chitin');
    // sacral spikes
    addPart(sweep([[0,0.075,-0.135],[0,0.04,-0.235],[0,-0.04,-0.32]], [0.042,0.03,0.003], {R:10,K:8,ref:[1,0,0],rzMul:0.55}),'root','dark');
    addPart(sweep([[0,-0.005,-0.14],[0,-0.04,-0.225],[0,-0.11,-0.28]], [0.034,0.024,0.003], {R:9,K:8,ref:[1,0,0],rzMul:0.55}),'root','dark');

    /* ---------- spine1 (abdomen) ---------- */
    function abdomen(o){
      return loftY({y0:-0.035,y1:0.255,R:14,K:14,
        r:(t,th)=>{
          const base=sampleTable([0,0.25,0.7,1],[o.r0,o.r1,o.r2,o.r3],t);
          const rib=0.07*Math.cos(t*Math.PI*o.ribs+o.phase);
          const strand=0.055*Math.cos(5*th+t*5.0+o.twist)+0.028*Math.cos(3*th-t*2.2);
          const m=1+rib+strand;
          return base*m;
        },
        rzMul:0.93,
        shade:(t,th)=>{ const rib=Math.cos(t*Math.PI*o.ribs+o.phase), st=Math.cos(5*th+t*5.0+o.twist); return 0.58+0.42*clamp(0.55+0.6*rib+0.35*st,0,1); }
      });
    }
    addPart(abdomen({r0:0.100,r1:0.135,r2:0.140,r3:0.147,ribs:4,phase:0.5,twist:0.6}),'spine1','chitin');
    addPart(sweep([[0,0.07,-0.115],[0,0.10,-0.195],[0,0.175,-0.245]], [0.036,0.028,0.003], {R:9,K:8,ref:[1,0,0],rzMul:0.55}),'spine1','dark');
    addPart(sweep([[0,0.0,-0.13],[0,0.03,-0.205],[0,0.08,-0.265]], [0.032,0.024,0.003], {R:9,K:8,ref:[1,0,0],rzMul:0.55}),'spine1','dark');

    /* ---------- spine2 ---------- */
    addPart(abdomen({r0:0.138,r1:0.168,r2:0.172,r3:0.158,ribs:5,phase:1.2,twist:1.4}),'spine2','chitin');
    addPart(sweep([[0,0.02,-0.145],[0,0.06,-0.235],[0,0.14,-0.29]], [0.04,0.031,0.003], {R:10,K:8,ref:[1,0,0],rzMul:0.55}),'spine2','dark');
    addPart(sweep([[0,0.10,-0.155],[0,0.145,-0.24],[0,0.23,-0.28]], [0.036,0.027,0.003], {R:9,K:8,ref:[1,0,0],rzMul:0.55}),'spine2','dark');
    addPart(sweep([[0,0.19,-0.14],[0,0.24,-0.21],[0,0.31,-0.24]], [0.032,0.024,0.003], {R:9,K:8,ref:[1,0,0],rzMul:0.55}),'spine2','dark');

    /* ---------- chest ---------- */
    addPart(loftY({y0:-0.04,y1:0.32,R:18,K:18,
      r:(t,th)=>{
        const base=sampleTable([0,0.2,0.55,0.85,1],[0.160,0.190,0.200,0.185,0.148],t);
        const rib=0.055*Math.cos(t*Math.PI*6+0.4);
        const strand=0.052*Math.cos(6*th+t*4.2)+0.025*Math.cos(4*th-t*3.0+0.7);
        return base*(1+rib+strand);
      },
      rx:null, rxMulUnused:0, rzMul:0.86,
      shade:(t,th)=>{ const rib=Math.cos(t*Math.PI*6+0.4), st=Math.cos(6*th+t*4.2); return 0.56+0.44*clamp(0.55+0.6*rib+0.4*st,0,1); }
    }),'chest','chitin');
    // rib arches: two sides x four
    const ribY=[0.015,0.078,0.141,0.203];
    for(let i=0;i<4;i++){
      const y0=ribY[i], yDrop=0.058+0.01*i, rxA=[0.214,0.230,0.236,0.220][i], rzA=[0.160,0.172,0.176,0.162][i], rT=[0.024,0.026,0.026,0.023][i];
      SIDES.forEach(({s})=>{
        const pts=[]; const N=9;
        for(let q=0;q<N;q++){
          const u=q/(N-1), phi=0.10*Math.PI+(0.86*Math.PI-0.10*Math.PI)*u;
          pts.push([s*Math.sin(phi)*rxA, y0-yDrop*Math.pow(u,1.35), 0.012-Math.cos(phi)*rzA]);
        }
        addPart(sweep(pts,(t)=>rT*sampleTable([0,0.14,0.5,0.86,1],[0.82,1.0,0.96,0.8,0.42],t),{R:16,K:10,ref:[0,1,0],shade:0.95}),'chest','chitin');
      });
    }
    // sternum plate
    addPart(sweep([[0,-0.035,0.165],[0,0.055,0.2],[0,0.16,0.212],[0,0.255,0.185],[0,0.3,0.135]],[0.036,0.055,0.06,0.052,0.028],{R:16,K:12,ref:[1,0,0],rxMul:0.58,rzMul:1.22,shade:0.93}),'chest','chitin');
    // dorsal crest blades
    for(let i=0;i<5;i++){
      const y=0.005+i*0.062, z=-0.16-(i===2?0.01:0);
      addPart(sweep([[0,y,z],[0,y+0.035,z-0.075],[0,y+0.115-i*0.006,z-0.12+i*0.008]],[0.046,0.034,0.003],{R:10,K:8,ref:[1,0,0],rzMul:0.55,shade:0.92}),'chest','dark');
    }
    // collar yoke
    addPart(sweep([[-0.33,0.205,0.02],[-0.2,0.272,0.055],[0,0.298,0.075],[0.2,0.272,0.055],[0.33,0.205,0.02]],(t)=>{const b=0.034+0.016*Math.sin(t*Math.PI);return b*(1+0.08*Math.cos(t*Math.PI*14));},{R:20,K:10,ref:[0,0,1],shade:0.9}),'chest','chitin');
    // shoulder girdle sockets
    SIDES.forEach(({s,n})=>{
      addPart(ellipsoid(s*0.335,0.20,0.02,0.118,0.13,0.118,{R:10,K:16,rib:0.07,ribFreq:2,strand:0.04,strandFreq:3,phase:s*0.5}),'chest','chitin');
    });

    /* ---------- neck ---------- */
    addPart(loftY({y0:-0.04,y1:0.255,R:14,K:14,
      r:(t,th)=>{ const base=mix(0.098,0.072,t)+0.008*Math.sin(t*Math.PI); const rib=0.05*Math.cos(t*Math.PI*10); const st=0.05*Math.cos(5*th+t*5); return base*(1+rib+st); },
      shade:(t,th)=>{ const rib=Math.cos(t*Math.PI*10); return 0.6+0.4*clamp(0.55+0.6*rib,0,1); }
    }),'neck','chitin');
    [0.25,0.5,0.78,1.05].forEach((a,i)=>{
      const pts=[]; for(let q=0;q<=5;q++){ const t=q/5, y=-0.02+t*0.25, r=mix(0.102,0.076,t)+0.005; pts.push([Math.cos(a*Math.PI*2)*r, y, Math.sin(a*Math.PI*2)*r*0.92]); }
      addPart(sweep(pts,(t)=>0.018+0.008*Math.sin(t*Math.PI),{R:12,K:8,ref:[1,0,0],shade:1.0}),'neck','chitin');
    });

    /* ---------- head ---------- */
    const HX=[-0.25,-0.15,-0.02,0.14,0.32,0.50,0.66,0.77,0.83];
    const HRX=[0.020,0.080,0.122,0.149,0.156,0.136,0.100,0.058,0.010];
    const HRZ=[0.016,0.065,0.116,0.144,0.150,0.131,0.092,0.050,0.008];
    const HCZ=[0.050,0.098,0.140,0.170,0.181,0.158,0.118,0.066,0.020];
    const hRx=(y)=>sampleTable(HX,HRX,y), hRz=(y)=>sampleTable(HX,HRZ,y), hCz=(y)=>sampleTable(HX,HCZ,y);
    addPart(loftY({y0:-0.25,y1:0.83,R:30,K:28,
      rx:(t,th)=>{ const y=mix(-0.25,0.83,t); const m=1+0.012*Math.cos(6*th+y*8.0)*(0.5+0.5*Math.sin(Math.PI*t)); return hRx(y)*m; },
      rz:(t,th)=>{ const y=mix(-0.25,0.83,t); const m=1+0.012*Math.cos(6*th+y*8.0)*(0.5+0.5*Math.sin(Math.PI*t)); return hRz(y)*m; },
      cz:(t)=>hCz(mix(-0.25,0.83,t)),
      shade:(t,th)=>0.95+0.05*Math.sin(Math.PI*t)
    }),'head','chitin');
    // cheek tubes / mandible cables
    SIDES.forEach(({s})=>{
      // upper lateral cable
      let pts=[]; [-0.06,0.06,0.20,0.36,0.52,0.67,0.78].forEach(y=>{ const rx=hRx(y), rz=hRz(y), cz=hCz(y); pts.push([s*rx*0.93, y, cz-rz*0.34]); });
      addPart(sweep(pts,(t)=>{const b=sampleTable([0,0.2,0.55,0.85,1],[0.022,0.035,0.036,0.027,0.010],t);return b*(1+0.13*Math.cos(t*Math.PI*16));},{R:26,K:10,ref:[0,1,0],shade:0.96}),'head','chitin');
      // lower lateral cable
      pts=[]; [-0.02,0.10,0.24,0.40,0.55,0.69,0.79].forEach(y=>{ const rx=hRx(y), rz=hRz(y), cz=hCz(y); pts.push([s*rx*0.78, y, cz-rz*0.74]); });
      addPart(sweep(pts,(t)=>{const b=sampleTable([0,0.25,0.6,0.88,1],[0.016,0.029,0.030,0.022,0.007],t);return b*(1+0.12*Math.cos(t*Math.PI*18+0.5));},{R:24,K:10,ref:[0,1,0],shade:0.98}),'head','chitin');
      // skull-base occipital cables
      pts=[]; [-0.25,-0.16,-0.04,0.08].forEach(y=>{ const rx=hRx(y), rz=hRz(y), cz=hCz(y); pts.push([s*rx*1.06, y, cz+rz*0.15]); });
      addPart(sweep(pts,(t)=>{const b=sampleTable([0,0.3,0.7,1],[0.020,0.036,0.038,0.02],t);return b*(1+0.10*Math.cos(t*Math.PI*12));},{R:16,K:10,ref:[0,1,0],shade:0.95}),'head','chitin');
      // maxilla rim
      pts=[]; [0.20,0.34,0.48,0.62,0.73,0.80,0.832].forEach(y=>{ const rx=hRx(y), rz=hRz(y), cz=hCz(y); pts.push([s*rx*0.66, y, cz-rz*0.86+0.014]); });
      addPart(sweep(pts,[0.03,0.042,0.046,0.04,0.03,0.018,0.003],{R:20,K:10,ref:[0,1,0],rxMul:0.86,rzMul:1.0,shade:0.9}),'head','dark');
      // small cheek thorns pointing back
      addPart(sweep([[s*0.10,0.12,0.17],[s*0.135,0.045,0.215],[s*0.15,-0.035,0.205]],[0.030,0.022,0.003],{R:10,K:8,ref:[1,0,0],rzMul:0.55}),'head','dark');
      // upper teeth
      const tLen=[0.050,0.068,0.083,0.072,0.055];
      for(let i=0;i<5;i++){
        const y=0.43+i*0.076; const rx=hRx(y), rz=hRz(y), cz=hCz(y);
        const x=s*rx*0.55, z=cz-rz*0.90+0.02;
        const l=tLen[i];
        addPart(sweep([[x,y,z],[x*0.92,y+0.020,z-l*0.42],[x*0.80,y+0.036,z-l]],[0.021,0.015,0.002],{R:5,K:6,ref:[1,0,0],shade:0.92}),'head','bone');
      }
      const fy=0.805, fz=hCz(fy)-hRz(fy)*0.9+0.012;
      addPart(sweep([[s*0.022,fy-0.02,fz],[s*0.026,fy+0.004,fz-0.04],[s*0.028,fy+0.012,fz-0.085]],[0.018,0.013,0.002],{R:5,K:6,ref:[1,0,0]}),'head','bone');
    });
    // dome top ridge spines (subtle)
    [0.02,0.11,0.20].forEach((y,i)=>{
      addPart(sweep([[0,y,hCz(y)+hRz(y)*0.9-0.015],[0,y-0.03,hCz(y)+hRz(y)+0.025],[0,y-0.075,hCz(y)+hRz(y)+0.04]],[0.026-i*0.004,0.018-i*0.003,0.002],{R:8,K:8,ref:[1,0,0],rzMul:0.55}),'head','dark');
    });

    /* ---------- jaw ---------- */
    const JY=[-0.03,0.05,0.18,0.32,0.44,0.52];
    const JRX=[0.088,0.105,0.102,0.085,0.055,0.022];
    const JRZ=[0.040,0.052,0.048,0.038,0.026,0.010];
    const jRx=(y)=>sampleTable(JY,JRX,y), jRz=(y)=>sampleTable(JY,JRZ,y);
    addPart(loftY({y0:-0.045,y1:0.51,R:14,K:16,
      rx:(t,th)=>{ const y=mix(-0.045,0.51,t); return jRx(y)*(1+0.04*Math.cos(t*Math.PI*6+0.3)+0.025*Math.cos(4*th+t*4)); },
      rz:(t,th)=>{ const y=mix(-0.045,0.51,t); return jRz(y)*(1+0.04*Math.cos(t*Math.PI*6+0.3)); },
      cz:(t)=>-0.012-0.012*t,
      shade:(t)=>0.72+0.28*clamp(0.55+0.6*Math.cos(t*Math.PI*6+0.3),0,1)
    }),'jaw','chitin');
    SIDES.forEach(({s})=>{
      // jaw side mandible tubes
      const pts=[]; [0.0,0.1,0.22,0.34,0.44,0.5].forEach(y=>{ pts.push([s*jRx(y)*0.9, y, -0.008]); });
      addPart(sweep(pts,(t)=>{const b=sampleTable([0,0.2,0.55,0.85,1],[0.022,0.03,0.03,0.022,0.008],t);return b*(1+0.13*Math.cos(t*Math.PI*14));},{R:20,K:10,ref:[0,1,0],shade:0.97}),'jaw','chitin');
      // lower teeth
      for(let i=0;i<5;i++){
        const y=0.23+i*0.058; const x=s*jRx(y)*0.62, z=-0.012-0.012*(y/0.51)+jRz(y)*0.88;
        const l=[0.045,0.058,0.070,0.060,0.045][i];
        addPart(sweep([[x,y,z],[x*0.94,y+0.015,z+l*0.45],[x*0.86,y+0.025,z+l]],[0.018,0.013,0.002],{R:5,K:6,ref:[1,0,0],shade:0.92}),'jaw','bone');
      }
      addPart(sweep([[s*0.018,0.495,-0.02],[s*0.022,0.51,0.012],[s*0.024,0.52,0.04]],[0.016,0.012,0.002],{R:5,K:6,ref:[1,0,0]}),'jaw','bone');
      // jaw back hinge ball
      addPart(ellipsoid(s*0.09,-0.005,-0.005,0.055,0.058,0.058,{R:8,K:12,rib:0.05,ribFreq:2}),'jaw','chitin');
    });

    /* ---------- inner jaw ---------- */
    addPart(loftY({y0:-0.03,y1:0.3,R:12,K:12,
      r:(t,th)=>{ const base=sampleTable([0,0.4,0.82,1],[0.052,0.055,0.045,0.052],t); const rib=0.06*Math.cos(t*Math.PI*8); return base*(1+rib+0.035*Math.cos(4*th+t*5)); },
      shade:(t)=>0.65+0.35*clamp(0.55+0.6*Math.cos(t*Math.PI*8),0,1)
    }),'innerJaw','chitin');
    [0,0.25,0.5,0.75].forEach((a,i)=>{
      const ang=a*TAU+Math.PI/4, x=Math.cos(ang)*0.03, z=Math.sin(ang)*0.03;
      addPart(sweep([[x,0.275,z],[x*1.5,0.34,z*1.5],[x*2.0,0.43,z*2.0]],[0.018,0.013,0.002],{R:5,K:6,ref:[0,0,1],shade:0.95}),'innerJaw','bone');
    });
    addPart(sweep([[0,0.27,0.02],[0,0.34,-0.015],[0,0.40,-0.02]],[0.016,0.011,0.002],{R:5,K:6,ref:[1,0,0]}),'innerJaw','bone');

    /* ---------- dorsal tubes ---------- */
    TUBE_DEFS.forEach((t)=>{
      const curve=(t.outer?0.17:0.13);
      addPart(loftY({y0:-0.015,y1:t.len,R:22,K:18,
        rx:(u)=>sampleTable([0,0.12,0.38,0.72,0.93,0.985,1],[0.047,0.051,0.058,0.055,0.043,0.045,0.062],u)*(1+0.02*Math.cos(u*Math.PI*9)),
        rz:(u)=>sampleTable([0,0.12,0.38,0.72,0.93,0.985,1],[0.047,0.051,0.058,0.055,0.043,0.045,0.062],u)*(1+0.02*Math.cos(u*Math.PI*9)),
        cz:(u,th)=>-curve*Math.pow(u,2.0)+0.002*Math.cos(th*5+u*6),
        cx:(u)=>t.side*(0.025+0.025*t.outer)*Math.pow(u,2.2),
        shade:(u)=>0.82+0.18*Math.sin(Math.PI*u),
        capStart:true,capEnd:true
      }),t.name,'glass');
      // inner throat bore
      addPart(loftY({y0:t.len-0.035,y1:t.len+0.012,R:4,K:14,rx:0.052,rz:0.052,cz:-curve*0.94,cx:t.side*(0.045+0.02*t.outer),shade:0.4,capStart:true,capEnd:true}),t.name,'dark');
    });

    /* ---------- arms ---------- */
    SIDES.forEach(({s,n})=>{
      // upper arm
      addPart(loftY({y0:-0.035,y1:L1+0.025,R:16,K:14,
        r:(t,th)=>{
          const base=sampleTable([0,0.14,0.4,0.72,1],[0.075,0.087,0.085,0.073,0.054],t);
          const rib=0.065*Math.cos(t*Math.PI*7+0.4+s);
          const st=0.055*Math.cos(5*th+t*6.0+s*1.3)+0.022*Math.cos(3*th-t*4.0);
          return base*(1+rib+st);
        },
        rzMul:0.92,
        shade:(t,th)=>{const rib=Math.cos(t*Math.PI*7+0.4+s), st=Math.cos(5*th+t*6.0+s*1.3);return 0.57+0.43*clamp(0.55+0.6*rib+0.35*st,0,1);}
      }),'upperArm'+n,'chitin');
      // shoulder ball
      addPart(ellipsoid(0,0,0,0.086,0.092,0.086,{R:9,K:14,rib:0.065,ribFreq:2,strand:0.035,strandFreq:3,phase:s}),'upperArm'+n,'chitin');
      // raised tricep band
      addPart(loftY({y0:0.33,y1:0.455,R:8,K:14,
        r:(t,th)=>{const base=sampleTable([0,0.5,1],[0.082,0.080,0.065],t);const rib=0.12*Math.cos(t*Math.PI*4+th*2.0);return base*(1+rib);},
        rzMul:0.94, shade:(t,th)=>0.7+0.3*clamp(0.5+0.5*Math.cos(t*Math.PI*4+th*2.0),0,1), capStart:false,capEnd:false
      }),'upperArm'+n,'dark');

      // forearm
      addPart(loftY({y0:-0.035,y1:L2+0.03,R:18,K:14,
        r:(t,th)=>{
          const base=sampleTable([0,0.15,0.45,0.8,1],[0.076,0.069,0.062,0.052,0.043],t);
          const rib=0.08*Math.cos(t*Math.PI*9+0.2+s*0.4);
          const st=0.07*Math.cos(6*th+t*8.5+s*1.1)+0.025*Math.cos(4*th-t*5.0);
          return base*(1+rib+st);
        },
        rzMul:0.92,
        shade:(t,th)=>{const rib=Math.cos(t*Math.PI*9+0.2+s*0.4), st=Math.cos(6*th+t*8.5+s*1.1);return 0.55+0.45*clamp(0.55+0.6*rib+0.38*st,0,1);}
      }),'forearm'+n,'chitin');
      addPart(ellipsoid(0,0,0,0.078,0.081,0.076,{R:9,K:14,rib:0.065,ribFreq:2,strand:0.035,strandFreq:3,phase:1.2+s}),'forearm'+n,'chitin');
      // elbow spurs
      addPart(sweep([[0,0.035,0],[0.05,-0.02,-0.04],[0.085,-0.105,-0.085]],[0.026,0.020,0.003],{R:10,K:8,ref:[0,0,1],rzMul:0.6}),'forearm'+n,'dark');
      addPart(sweep([[0,0.03,0],[-0.04,-0.025,-0.035],[-0.068,-0.095,-0.07]],[0.022,0.018,0.003],{R:10,K:8,ref:[0,0,1],rzMul:0.6}),'forearm'+n,'dark');
      // wrist gauntlet
      addPart(loftY({y0:L2-0.135,y1:L2-0.015,R:10,K:14,
        r:(t,th)=>{const base=sampleTable([0,0.25,0.8,1],[0.050,0.060,0.056,0.048],t); const rb=0.12*Math.cos(t*Math.PI*5+th*1.0); return base*(1+rb);},
        rzMul:0.94, shade:(t,th)=>0.62+0.38*clamp(0.5+0.55*Math.cos(t*Math.PI*5+th),0,1)
      }),'forearm'+n,'glass');

      // hand palm
      addPart(loftY({y0:-0.025,y1:0.205,R:12,K:14,
        rx:(t,th)=>{const base=sampleTable([0,0.2,0.55,0.85,1],[0.052,0.074,0.082,0.075,0.052],t); const st=0.06*Math.cos(4*th+t*5); return base*(1+0.04*Math.cos(t*Math.PI*5)+st);},
        rz:(t,th)=>{const base=sampleTable([0,0.2,0.55,0.85,1],[0.035,0.043,0.043,0.038,0.027],t); const st=0.06*Math.cos(4*th+t*5); return base*(1+0.04*Math.cos(t*Math.PI*5)+st);},
        shade:(t,th)=>0.65+0.35*clamp(0.5+0.5*Math.cos(t*Math.PI*5),0,1)
      }),'hand'+n,'chitin');
      addPart(ellipsoid(0,0,0,0.056,0.059,0.050,{R:8,K:12,rib:0.05,ribFreq:2}),'hand'+n,'chitin');
      // knuckle ridge
      addPart(ellipsoid(0,0.17,0.005,0.066,0.035,0.038,{R:8,K:12,rib:0.07,ribFreq:2,phase:0.3}),'hand'+n,'dark');

      // fingers
      DIGITS.forEach((d,i)=>{
        const bnA='f'+n+i+'a', bnB='f'+n+i+'b', r=d.r;
        addPart(loftY({y0:-0.012,y1:d.l1+0.012,R:8,K:10,
          r:(t,th)=>{const base=mix(r,r*0.86,t)*(1+0.06*Math.cos(t*Math.PI*5)+0.04*Math.cos(3*th+t*4));return base;},
          rzMul:0.94, shade:(t)=>0.7+0.3*clamp(0.55+0.5*Math.cos(t*Math.PI*5),0,1)
        }),bnA,'chitin');
        addPart(ellipsoid(0,0,0,r*1.13,r*1.16,r*1.13,{R:6,K:8,rib:0.05,ribFreq:2}),bnA,'chitin');
        addPart(loftY({y0:-0.012,y1:d.l2+0.02,R:8,K:10,
          r:(t,th)=>{const base=mix(r*0.84,r*0.56,t)*(1+0.07*Math.cos(t*Math.PI*5)+0.04*Math.cos(3*th-t*4));return base;},
          rzMul:0.94, shade:(t)=>0.68+0.32*clamp(0.55+0.5*Math.cos(t*Math.PI*5),0,1)
        }),bnB,'chitin');
        addPart(ellipsoid(0,0,0,r*0.93,r*0.96,r*0.93,{R:6,K:8,rib:0.05,ribFreq:2}),bnB,'chitin');
        const cl=d.claw, y0=d.l2-0.02;
        addPart(sweep([[0,y0,0],[0,y0+cl*0.32,-cl*0.10],[0,y0+cl*0.65,-cl*0.27],[0,y0+cl*0.95,-cl*0.42]],[r*0.70,r*0.56,r*0.33,0.002],{R:7,K:7,ref:[1,0,0],rzMul:0.78,shade:0.95}),bnB,'steel');
      });
    });

    /* ---------- legs ---------- */
    SIDES.forEach(({s,n})=>{
      // thigh
      addPart(loftY({y0:-0.04,y1:THIGH_L+0.03,R:18,K:14,
        r:(t,th)=>{
          const base=sampleTable([0,0.14,0.42,0.74,1],[0.086,0.100,0.104,0.089,0.065],t);
          const rib=0.06*Math.cos(t*Math.PI*9+0.3+s*0.5);
          const st=0.06*Math.cos(5*th+t*5.5+s)+0.022*Math.cos(3*th-t*3.2);
          return base*(1+rib+st);
        },
        rzMul:0.92,
        shade:(t,th)=>{const rib=Math.cos(t*Math.PI*9+0.3+s*0.5), st=Math.cos(5*th+t*5.5+s);return 0.57+0.43*clamp(0.55+0.6*rib+0.36*st,0,1);}
      }),'thigh'+n,'chitin');
      addPart(ellipsoid(0,0,0,0.094,0.100,0.092,{R:9,K:14,rib:0.06,ribFreq:2,strand:0.035,strandFreq:3,phase:s*0.7}),'thigh'+n,'chitin');
      // thigh guard band
      addPart(loftY({y0:0.19,y1:0.32,R:10,K:14,
        r:(t,th)=>{const base=sampleTable([0,0.35,0.7,1],[0.103,0.111,0.106,0.095],t); const rb=0.10*Math.cos(t*Math.PI*4+th*2.0+s); return base*(1+rb);},
        rzMul:0.93, shade:(t,th)=>0.64+0.36*clamp(0.5+0.55*Math.cos(t*Math.PI*4+th*2.0+s),0,1), capStart:false,capEnd:false
      }),'thigh'+n,'dark');

      // shin
      addPart(loftY({y0:-0.04,y1:SHIN_L+0.035,R:18,K:14,
        r:(t,th)=>{
          const base=sampleTable([0,0.2,0.5,0.8,1],[0.079,0.071,0.064,0.055,0.044],t);
          const rib=0.075*Math.cos(t*Math.PI*11+0.1+s*0.3);
          const st=0.075*Math.cos(6*th+t*7.5+s*1.2)+0.025*Math.cos(4*th-t*4.5);
          return base*(1+rib+st);
        },
        rzMul:0.92,
        shade:(t,th)=>{const rib=Math.cos(t*Math.PI*11+0.1+s*0.3), st=Math.cos(6*th+t*7.5+s*1.2);return 0.55+0.45*clamp(0.55+0.6*rib+0.38*st,0,1);}
      }),'shin'+n,'chitin');
      addPart(ellipsoid(0,0,0,0.087,0.093,0.087,{R:9,K:14,rib:0.06,ribFreq:2,strand:0.035,strandFreq:3,phase:0.4+s}),'shin'+n,'chitin');
      // knee cap on local +Z
      addPart(ellipsoid(0,0.022,0.068,0.050,0.066,0.040,{R:9,K:14,rib:0.075,ribFreq:2,phase:0.8}),'shin'+n,'chitin');
      // calf blade
      addPart(sweep([[0,0.11,-0.055],[0,0.075,-0.135],[0,-0.005,-0.185]],[0.035,0.028,0.003],{R:10,K:8,ref:[1,0,0],rzMul:0.55}),'shin'+n,'dark');
      addPart(sweep([[0,0.30,-0.05],[0,0.27,-0.115],[0,0.22,-0.155]],[0.028,0.022,0.003],{R:9,K:8,ref:[1,0,0],rzMul:0.55}),'shin'+n,'dark');
      // ankle gauntlet
      addPart(loftY({y0:SHIN_L-0.12,y1:SHIN_L+0.01,R:10,K:14,
        r:(t,th)=>{const base=sampleTable([0,0.3,0.8,1],[0.054,0.062,0.057,0.050],t); const rb=0.12*Math.cos(t*Math.PI*5+th); return base*(1+rb);},
        rzMul:0.94, shade:(t,th)=>0.62+0.38*clamp(0.5+0.55*Math.cos(t*Math.PI*5+th),0,1)
      }),'shin'+n,'glass');

      // foot
      addPart(loftY({y0:-0.10,y1:0.265,R:14,K:14,
        rx:(t,th)=>{const base=sampleTable([0,0.18,0.42,0.74,1],[0.038,0.055,0.070,0.077,0.054],t); return base*(1+0.04*Math.cos(t*Math.PI*5)+0.03*Math.cos(4*th+t*3));},
        rz:(t,th)=>{const base=sampleTable([0,0.18,0.42,0.74,1],[0.028,0.042,0.049,0.045,0.031],t); return base*(1+0.04*Math.cos(t*Math.PI*5)+0.03*Math.cos(4*th+t*3));},
        cz:(t)=>-0.008+0.006*Math.sin(t*Math.PI),
        shade:(t)=>0.65+0.35*clamp(0.55+0.5*Math.cos(t*Math.PI*5),0,1)
      }),'foot'+n,'chitin');
      addPart(ellipsoid(0,-0.005,0.002,0.056,0.066,0.063,{R:8,K:14,rib:0.06,ribFreq:2,phase:0.9}),'foot'+n,'chitin');
      // instep ridges
      addPart(sweep([[0,-0.02,0.048],[0,0.07,0.058],[0,0.16,0.047],[0,0.235,0.022]],[0.03,0.037,0.03,0.012],{R:12,K:9,ref:[1,0,0],rzMul:0.8,shade:0.95}),'foot'+n,'dark');
      addPart(sweep([[-0.055,0.02,0.038],[-0.068,0.09,0.045],[-0.055,0.18,0.028]],[0.022,0.03,0.012],{R:10,K:8,ref:[1,0,0],rzMul:0.8,shade:0.95}),'foot'+n,'dark');
      addPart(sweep([[0.055,0.02,0.038],[0.068,0.09,0.045],[0.055,0.18,0.028]],[0.022,0.03,0.012],{R:10,K:8,ref:[1,0,0],rzMul:0.8,shade:0.95}),'foot'+n,'dark');
      // heel spur
      addPart(sweep([[0,-0.075,0.012],[0,-0.155,0.036],[0,-0.225,0.095]],[0.036,0.027,0.003],{R:12,K:9,ref:[1,0,0],rzMul:0.68,shade:0.96}),'foot'+n,'steel');

      // toes
      addPart(ellipsoid(0,0.006,0.0,0.072,0.036,0.030,{R:8,K:14,rib:0.06,ribFreq:2}),'toe'+n,'chitin');
      const toeX=[-0.062,0.0,0.062];
      for(let i=0;i<3;i++){
        const tx=toeX[i], mid=tx===0?-0.012:0;
        addPart(sweep([[tx*0.78,-0.008,-0.004],[tx*1.02,0.07,-0.028],[tx*1.22,0.145,-0.082+mid]],[0.030,0.024,0.013,0.002],{R:8,K:7,ref:[1,0,0],rzMul:0.76,shade:0.96}),'toe'+n,'steel');
        addPart(sweep([[tx*0.9,0.0,0.012],[tx*1.15,0.05,0.025],[tx*1.35,0.095,0.02]],[0.014,0.01,0.002],{R:5,K:6,ref:[0,1,0],rzMul:0.7}),'toe'+n,'steel');
      }
    });

    /* ---------- tail ---------- */
    for(let i=0;i<TAIL_N;i++){
      const u=i/(TAIL_N-1), baseR=mix(0.075,0.038,u);
      addPart(loftY({y0:-0.02,y1:TAIL_SEG+0.022,R:10,K:12,
        r:(t,th)=>{
          const base=baseR*mix(1.12,0.94,clamp(t*1.5,0,1))*mix(0.94,1.0,t);
          const rib=0.085*Math.cos(t*Math.PI*4.0+i*0.7);
          const st=0.055*Math.cos(4*th+t*5.0+i*0.9)+0.025*Math.cos(2*th-t*3.0);
          return base*(1+rib+st);
        },
        rzMul:0.92,
        shade:(t,th)=>{const rib=Math.cos(t*Math.PI*4.0+i*0.7), st=Math.cos(4*th+t*5.0+i*0.9);return 0.56+0.44*clamp(0.55+0.6*rib+0.35*st,0,1);}
      }),'tail'+i,'chitin');
      // dorsal fin blade
      const zr=baseR*0.86, fin=0.05+0.045*Math.sin(u*Math.PI)+0.02*u;
      addPart(sweep([[0,0.025,zr*0.7],[0,0.085,zr+fin*0.55],[0,0.165,zr+fin]],[0.036,0.028,0.003],{R:9,K:8,ref:[1,0,0],rxMul:1.35,rzMul:0.5,shade:0.95}),'tail'+i,'dark');
    }
    // tail blade
    addPart(loftY({y0:0,y1:TAIL_BLADE,R:18,K:14,
      rx:(t)=>sampleTable([0,0.1,0.28,0.52,0.78,1],[0.044,0.060,0.077,0.068,0.041,0.002],t),
      rz:(t)=>sampleTable([0,0.1,0.28,0.52,0.78,1],[0.035,0.043,0.040,0.029,0.015,0.002],t),
      cz:(t)=>{const y=t*TAIL_BLADE; return sampleTable([0,0.04,0.14,0.26,0.40],[0,0.012,0.034,0.05,0.04],y);},
      shade:(t)=>0.85+0.15*Math.sin(t*Math.PI), capStart:true, capEnd:true
    }),'tailBlade','steel');
  }

function mergePartData(list) {
  const byBoneMat = new Map();
  for (const part of list) {
    const key = part.bone + ':' + part.mat;
    let bucket = byBoneMat.get(key);
    if (!bucket) {
      bucket = { bone: part.bone, mat: part.mat, pos: [], nrm: [], shade: [], idx: [], vcount: 0 };
      byBoneMat.set(key, bucket);
    }
    const g = part.geo;
    const base = bucket.vcount;
    for (let i = 0; i < g.pos.length; i++) bucket.pos.push(g.pos[i]);
    for (let i = 0; i < g.nrm.length; i++) bucket.nrm.push(g.nrm[i]);
    for (let i = 0; i < g.shade.length; i++) bucket.shade.push(g.shade[i]);
    for (let i = 0; i < g.idx.length; i++) bucket.idx.push(g.idx[i] + base);
    bucket.vcount += g.pos.length / 3;
  }
  const out = [];
  for (const bucket of byBoneMat.values()) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(bucket.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(bucket.nrm, 3));
    const colors = new Float32Array(bucket.vcount * 3);
    for (let i = 0; i < bucket.vcount; i++) {
      const s = bucket.shade[i] ?? 1;
      colors[i * 3] = s; colors[i * 3 + 1] = s; colors[i * 3 + 2] = s;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const IndexArray = bucket.vcount > 65535 ? Uint32Array : Uint16Array;
    geo.setIndex(new THREE.BufferAttribute(new IndexArray(bucket.idx), 1));
    geo.computeBoundingSphere();
    out.push({ bone: bucket.bone, mat: bucket.mat, geometry: geo });
  }
  return out;
}

let MODEL_DATA = null;
function getModelData() {
  if (MODEL_DATA) return MODEL_DATA;
  parts = [];
  buildMeshes();
  const merged = mergePartData(parts);
  parts = [];
  const byBone = new Map();
  for (const p of merged) {
    if (!byBone.has(p.bone)) byBone.set(p.bone, []);
    byBone.get(p.bone).push(p);
  }
  MODEL_DATA = { boneDefs, buckets: byBone };
  return MODEL_DATA;
}

const MODEL_SCALE = 0.96;

const THIGH_LEN = THIGH_L, SHIN_LEN = SHIN_L;

const XENO_MATERIAL_KEYS = {
  chitin: 'xenoChitin',
  dark: 'xenoDark',
  glass: 'xenoGlass',
  steel: 'xenoSteel',
  bone: 'xenoBone',
};

  function blankPose(){
    return {
      rootX:0,rootY:-0.155,rootZ:0,rootPitch:0.10,rootYaw:-0.08,rootRoll:0,
      s1x:0.15,s2x:0.19,chx:0.18,s1z:0,s2z:0,chz:0,s1y:0,s2y:0,chy:-0.08,
      neckx:-0.10,neckz:0.04,necky:0,headx:0.20,headz:0.15,heady:0.04,
      jaw:0.05,innerOut:0,
      armLx:-0.42,armLy:0.64,armLz:0.05, armRx:0.42,armRy:0.64,armRz:0.05,
      handLx:-0.18,handLy:-0.28,handLz:0.10, handRx:0.22,handRy:0.32,handRz:-0.12,handW:0,
      footLx:-0.30,footLy:0.112,footLz:-0.06,footLyaw:-0.30,footLpitch:0.0,footLroll:0.03,
      footRx:0.285,footRy:0.112,footRz:0.20,footRyaw:0.20,footRpitch:-0.02,footRroll:-0.03,
      toeL:0.16,toeR:0.16,curlL:0.42,curlR:0.62,
      armPoleX:0.30,armPoleY:0.10,armPoleZ:-1.0, legPoleX:0.20,legPoleY:0.0,legPoleZ:1.0,
      tubeFlare:0.0,tubeSway:0.08,
      tailAmp:0.15,tailLift:0.0,tailSpeed:1.55,tailPhase:0.6
    };
  }
  function pulse(t,t0,t1,t2,t3){
    if(t<t0||t>=t3) return 0;
    if(t<t1) return sstep(t0,t1,t);
    if(t<t2) return 1;
    return 1-sstep(t2,t3,t);
  }
  function poseIdle(t){
    const p=blankPose();
    const s=Math.sin, c=Math.cos;
    p.rootX=0.022*s(t*0.57+0.4);
    p.rootY=-0.155+0.016*s(t*1.45)+0.008*s(t*0.63+1.1);
    p.rootZ=0.015*s(t*0.5+1.0);
    p.rootPitch=0.10+0.022*s(t*1.45+0.3);
    p.rootYaw=-0.08+0.055*s(t*0.31+0.2);
    p.rootRoll=0.022*s(t*0.8+0.5);
    p.s1x=0.15+0.018*s(t*1.45+0.2); p.s2x=0.19+0.024*s(t*1.45+0.5); p.chx=0.18+0.034*s(t*1.45+0.8);
    p.s1z=0.018*s(t*0.6); p.s2z=-0.022*s(t*0.6+0.4); p.chz=0.018*s(t*0.6+0.9);
    p.chy=-0.08+0.055*s(t*0.42+0.3);
    p.neckx=-0.10+0.028*s(t*1.45+1.0);
    p.neckz=0.05*s(t*0.5+1.0);
    p.headx=0.20+0.055*s(t*0.53+1.2);
    p.headz=0.15+0.24*s(t*0.37)+0.04*s(t*1.1);
    p.heady=0.05*s(t*0.71);
    p.jaw=0.05+0.05*(0.5+0.5*s(t*0.86+0.2));
    // arms hang at the sides, slight sway
    p.armLx=-0.42+0.025*s(t*0.5+1.0); p.armLy=0.64+0.025*s(t*1.25+1.0); p.armLz=0.05+0.04*s(t*0.4);
    p.armRx=0.42+0.025*s(t*0.6+2.0); p.armRy=0.64+0.025*s(t*1.3+0.4); p.armRz=0.05+0.04*s(t*0.45+1.0);
    p.handLx=-0.18+0.09*s(t*0.72+0.4); p.handLy=-0.28+0.06*s(t*0.5); p.handLz=0.10+0.1*s(t*0.65);
    p.handRx=0.22+0.1*s(t*0.8+1.0); p.handRy=0.32+0.08*s(t*0.55+0.3); p.handRz=-0.12+0.1*s(t*0.7+2.0);
    p.curlL=0.44+0.08*s(t*1.8+0.3)+0.04*s(t*3.1); p.curlR=0.62+0.09*s(t*2.0+1.4)+0.04*s(t*3.4+0.7);
    p.tubeSway=0.10+0.04*s(t*0.8); p.tubeFlare=0.02+0.03*s(t*0.65+0.4);
    p.tailAmp=0.16+0.03*s(t*0.7); p.tailLift=0.06*s(t*0.9+0.5); p.tailSpeed=1.55; p.tailPhase=0.6+t*0.25;
    return p;
  }

  // Crawling stalk: low quadrupedal xenomorph crawl with a diagonal gait
  // (left hand + right foot swing together, then right hand + left foot).
  function poseStalk(t,st){
    const p=blankPose();
    const s=Math.sin, c=Math.cos;
    const PER=0.92, w=TAU/PER, ph=st*w;
    const aL=ph, aR=ph+Math.PI, lL=ph+Math.PI, lR=ph;
    const lift=(a)=>Math.max(0,s(a));
    // hands: long reach forward past the chest, drag back beside the ribs;
    // claws flat on the ground, palm down (handW)
    p.handW=1;
    p.armLx=-0.48-0.05*c(aL); p.armRx=0.48+0.05*c(aR);
    p.armLz=0.68-0.34*c(aL);  p.armRz=0.68-0.34*c(aR);
    p.armLy=0.150+0.20*lift(aL)+0.06*lift(aL)*lift(aL);
    p.armRy=0.150+0.20*lift(aR)+0.06*lift(aR)*lift(aR);
    // elbows flare high & wide, knees splay out like a hunting lizard
    p.armPoleX=0.95; p.armPoleY=0.80; p.armPoleZ=-0.30;
    p.legPoleX=0.85; p.legPoleY=0.35; p.legPoleZ=0.65;
    // hands: palm down, claws gripping the floor when planted (handW does the main orientation)
    p.handLx=-0.06-0.22*lift(aL); p.handLy=0.0; p.handLz=0.30+0.25*lift(aL);
    p.handRx=-0.06-0.22*lift(aR); p.handRy=0.0; p.handRz=-0.30-0.25*lift(aR);
    // feet: crouched, stepping under the hips
    p.footLx=-0.31-0.04*c(lL); p.footRx=0.31+0.04*c(lR);
    p.footLz=0.02-0.22*c(lL);  p.footRz=0.02-0.22*c(lR);
    p.footLy=0.128+0.15*lift(lL); p.footRy=0.128+0.15*lift(lR);
    p.footLpitch=-0.04+0.30*lift(lL); p.footRpitch=-0.04+0.30*lift(lR);
    p.footLyaw=-0.42+0.12*lift(lL); p.footRyaw=0.42-0.12*lift(lR);
    p.toeL=0.16-0.14*lift(lL); p.toeR=0.16-0.14*lift(lR);
    // low, forward-sloping torso with a lateral crawl wriggle
    p.rootX=0.05*s(ph+0.4);
    p.rootY=-0.545+0.032*c(2*ph+0.5)+0.008*s(t*1.1);
    p.rootZ=0.06+0.045*s(2*ph+0.7);
    p.rootPitch=0.62+0.04*c(2*ph+0.4);
    p.rootYaw=-0.02+0.12*s(ph+0.1);
    p.rootRoll=0.07*s(ph+0.3);
    p.s1x=0.25+0.03*c(2*ph+0.2); p.s2x=0.30+0.03*c(2*ph+0.5); p.chx=0.24+0.03*c(2*ph+0.8);
    p.s1z=0.04*s(ph+0.2); p.s2z=0.045*s(ph+0.6); p.chz=-0.05*s(ph+0.4);
    p.chy=0.16*s(ph+0.1);
    p.neckx=-0.06+0.04*c(2*ph+0.9);
    p.neckz=0.10*s(ph+1.1);
    p.headx=1.30+0.06*s(2*ph+0.2)+0.04*s(t*0.9);
    p.headz=0.10+0.10*s(ph*0.5+0.7)+0.12*s(t*0.4);
    p.heady=0.06*s(ph+1.1);
    p.jaw=0.16+0.09*(0.5+0.5*s(t*1.5+0.5));
    p.curlL=0.14+0.42*lift(aL)+0.05*s(t*2.2); p.curlR=0.14+0.42*lift(aR)+0.05*s(t*2.1);
    p.tubeSway=0.18+0.06*s(ph*2); p.tubeFlare=0.06+0.05*s(ph);
    p.tailAmp=0.32+0.08*s(ph); p.tailLift=0.32+0.10*s(ph*0.5); p.tailSpeed=2.1; p.tailPhase=0.3+t*0.4;
    return p;
  }

  function poseRoar(t,st){
    const p=poseIdle(t);
    const inhale=pulse(st,0.0,0.46,0.72,1.02);
    const burst=pulse(st,0.86,1.24,2.58,3.12);
    const inner=pulse(st,1.02,1.42,2.42,2.92);
    const tremble=burst*Math.sin(st*25.0);
    const tremble2=burst*Math.sin(st*31.0+0.8);
    // inhale / coil
    p.rootY-=0.13*inhale; p.rootZ-=0.06*inhale; p.rootPitch+=0.10*inhale;
    p.s1x+=0.07*inhale; p.s2x+=0.11*inhale; p.chx+=0.12*inhale;
    p.neckx+=0.14*inhale; p.headx-=0.28*inhale; p.headz-=0.10*inhale;
    p.armLx+=0.14*inhale; p.armLy-=0.11*inhale; p.armLz-=0.22*inhale;
    p.armRx-=0.13*inhale; p.armRy-=0.10*inhale; p.armRz-=0.24*inhale;
    p.curlL+=0.38*inhale; p.curlR+=0.38*inhale; p.toeL+=0.06*inhale; p.toeR+=0.06*inhale;
    p.tubeFlare-=0.18*inhale; p.tailAmp-=0.08*inhale; p.tailLift-=0.12*inhale;
    // burst / roar
    p.rootY+=0.07*burst; p.rootZ-=0.03*burst; p.rootPitch-=0.03*burst+(0.008*inhale*tremble);
    p.rootYaw+=0.06*burst; p.rootRoll+=0.012*tremble2*burst;
    p.s1x-=0.08*burst; p.s2x-=0.07*burst; p.chx-=0.05*burst;
    p.chy+=0.12*burst; p.chz+=0.018*tremble;
    p.neckx-=0.12*burst; p.neckz+=0.04*tremble2;
    p.headx+=0.46*burst+0.03*tremble; p.headz=0.15+0.08*burst+0.055*tremble2; p.heady+=0.05*tremble;
    p.jaw=0.06+0.62*burst+0.035*tremble2; p.innerOut=1.15*inner;
    p.armLx-=0.24*burst; p.armLy+=0.24*burst+0.015*tremble; p.armLz-=0.04*burst;
    p.armRx+=0.18*burst; p.armRy+=0.56*burst-0.015*tremble; p.armRz-=0.33*burst;
    p.handLx-=0.25*burst; p.handLy-=0.70*burst; p.handLz+=0.40*burst;
    p.handRx-=0.20*burst; p.handRy+=0.65*burst; p.handRz-=0.35*burst;
    p.curlL-=0.38*burst; p.curlR-=0.52*burst;
    p.toeL-=0.04*burst; p.toeR-=0.04*burst;
    p.tubeFlare+=0.42*burst+0.06*inhale*tremble;
    p.tubeSway+=0.26*burst;
    p.tailAmp+=0.22*burst; p.tailLift+=0.26*burst; p.tailSpeed=1.6+1.2*burst; p.tailPhase+=0.9*burst;
    return p;
  }

  function poseLunge(t,st){
    const p=poseIdle(t);
    const coil=pulse(st,0.0,0.36,0.58,0.92);
    const leap=pulse(st,0.70,1.00,1.22,1.72);
    const strike=pulse(st,0.72,0.94,1.50,1.68); // claws extended toward the target
    const reach=pulse(st,0.72,0.90,1.00,1.12);  // fingers splay open
    const grab=pulse(st,1.04,1.16,1.46,1.64);   // claws rake inward and clamp
    const inner=pulse(st,0.86,1.05,1.22,1.42);
    const land=pulse(st,1.50,1.78,1.92,2.50);
    const lungeZ=0.78*leap;
    // coil: crouch back, claws drawn up
    p.rootY-=0.20*coil; p.rootZ-=0.10*coil; p.rootPitch+=0.10*coil; p.rootYaw+=0.10*coil;
    p.s1x+=0.06*coil; p.s2x+=0.12*coil; p.chx+=0.12*coil; p.chy-=0.14*coil;
    p.neckx+=0.10*coil; p.headx-=0.26*coil; p.headz-=0.14*coil;
    p.jaw=0.10+0.42*coil;
    p.armRx+=0.10*coil; p.armRy+=0.14*coil; p.armRz-=0.26*coil;
    p.armLx-=0.10*coil; p.armLy+=0.14*coil; p.armLz-=0.26*coil;
    p.curlL+=0.30*coil; p.curlR+=0.30*coil;
    p.footLpitch-=0.08*coil; p.footRpitch-=0.08*coil;
    p.tailAmp-=0.05*coil; p.tailLift+=0.22*coil;
    p.tubeFlare-=0.14*coil;
    // explosive pounce
    p.rootY+=0.08*leap-0.15*land; p.rootZ+=lungeZ+0.06*land; p.rootPitch-=0.12*leap+0.05*land; p.rootYaw+=0.05*leap;
    p.rootRoll-=0.03*leap;
    p.s2x-=0.14*leap+0.08*land; p.chx-=0.09*leap+0.09*land; p.chy+=0.24*leap;
    p.neckx-=0.06*leap; p.headx+=0.02*leap-0.2*land; p.headz-=0.10*leap;
    p.jaw=0.06+0.35*coil+0.92*leap-0.02*land; p.innerOut=1.05*inner;
    // both arms thrust forward; claws splay open, then rake inward and clamp shut like grabbing prey
    p.handW=strike*0.9;
    const fwd=lungeZ*0.90;
    p.rootPitch+=0.14*strike+0.06*grab; p.chx+=0.06*strike;
    p.armLx=-0.42-0.34*strike+0.40*grab; p.armRx=0.42+0.34*strike-0.40*grab;
    p.armLy=0.64+0.48*strike-0.08*grab-0.10*land; p.armRy=p.armLy;
    p.armLz+=fwd+0.55*strike+0.35*reach+0.25*grab;
    p.armRz+=fwd+0.58*strike+0.38*reach+0.22*grab;
    p.curlL=0.42-0.42*reach+1.15*grab; p.curlR=0.62-0.55*reach+1.10*grab;
    // wrist roll as the claws hook inward
    p.handLx+=0.35*reach+0.30*grab; p.handRx+=0.35*reach+0.30*grab;
    p.handLz-=0.20*reach+0.50*grab; p.handRz+=0.20*reach+0.50*grab;
    // feet leave the stage during the pounce
    p.footLy+=0.26*leap; p.footLz+=0.24*leap; p.footLpitch+=0.45*leap;
    p.footRy+=0.20*leap; p.footRz+=0.36*leap; p.footRpitch+=0.5*leap;
    p.toeL+=0.25*leap; p.toeR+=0.25*leap;
    p.footLy-=0.025*land; p.footRy-=0.025*land;
    p.tailAmp+=0.26*leap; p.tailLift-=0.10*leap; p.tailSpeed=1.5+1.6*leap; p.tailPhase+=0.9*leap;
    p.tubeFlare+=0.22*leap; p.tubeSway+=0.28*leap;
    return p;
  }

export function createXenomorphRig(mats, id = 1) {
  const data = getModelData();
  const root = new THREE.Group();
  const inner = new THREE.Group();
  // Original model faces +Z; Hull Punch actors face local -Z.
  inner.rotation.y = Math.PI;
  inner.scale.setScalar(MODEL_SCALE);
  root.add(inner);

  const matMap = {};
  for (const [key, matName] of Object.entries(XENO_MATERIAL_KEYS)) matMap[key] = mats[matName];

  const boneGroups = new Array(NB);
  for (let i = 0; i < NB; i++) {
    const g = new THREE.Group();
    const bucket = data.buckets.get(i);
    if (bucket) {
      for (const part of bucket) {
        const mesh = new THREE.Mesh(part.geometry, matMap[part.mat] || mats.xenoChitin);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        g.add(mesh);
      }
    }
    inner.add(g);
    boneGroups[i] = g;
  }

  const worldM = new Array(NB), worldQ = new Array(NB), worldP = new Array(NB);
  const BASE_ROOT_POS = BASE_ROOT.slice();
  const POSE_KEYS = Object.keys(blankPose());
  let P = blankPose();
  const state = { walkT: ((id * 0.73) % 3), time: 0 };

  function blendPoseToward(target, alpha) {
    for (let i = 0; i < POSE_KEYS.length; i++) {
      const k = POSE_KEYS[i];
      P[k] += (target[k] - P[k]) * alpha;
    }
  }

  function fk(i, dq, overridePos){
    const b=boneDefs[i];
    let pos,q;
    if(b.parent<0){
      pos=V.add(BASE_ROOT_POS,[P.rootX,P.rootY,P.rootZ]);
      q=dq||Q.id;
    } else {
      pos=M4.point(worldM[b.parent], overridePos||b.localPos);
      q=Q.mul(Q.mul(worldQ[b.parent], dq||Q.id), b.localRestQ);
    }
    worldQ[i]=q; worldP[i]=pos; worldM[i]=Q.toM4(q,pos);
  }

  function solveIK(A,T,l1,l2,pole){
    const dv=V.sub(T,A); let d=V.len(dv);
    const u=d>1e-5?V.mul(dv,1/d):[0,-1,0];
    d=clamp(d,Math.abs(l1-l2)+0.02,l1+l2-0.004);
    const C=V.madd(A,u,d);
    let p=V.madd(pole,u,-V.dot(pole,u));
    if(V.len(p)<1e-4){ p=V.cross(u,[1,0,0]); if(V.len(p)<1e-4) p=V.cross(u,[0,0,1]); }
    p=V.norm(p);
    const a=(l1*l1-l2*l2+d*d)/(2*d);
    const h=Math.sqrt(Math.max(0,l1*l1-a*a));
    const Bp=V.add(V.madd(A,u,a),V.mul(p,h));
    return {A,B:Bp,C,dirU:V.norm(V.sub(Bp,A)),dirL:V.norm(V.sub(C,Bp))};
  }


  function qSpine(x,z,y){ return Q.mul(Q.qy(y||0), Q.mul(Q.qx(x||0), Q.qz(z||0))); }
  function updateSkeleton(t){
    // root
    const qRoot=Q.mul(Q.qy(P.rootYaw), Q.mul(Q.qx(P.rootPitch), Q.qz(P.rootRoll)));
    fk(B.root,qRoot);
    // spine
    fk(B.spine1,qSpine(P.s1x,P.s1z,P.s1y));
    fk(B.spine2,qSpine(P.s2x,P.s2z,P.s2y));
    fk(B.chest,qSpine(P.chx,P.chz,P.chy));
    fk(B.neck,qSpine(P.neckx,P.neckz,P.necky));
    // head deltas act in neck-local axes: +pitch raises the snout, +yaw turns toward its right
    fk(B.head,Q.mul(Q.qy(P.headz),Q.mul(Q.qx(-P.headx),Q.qz(P.heady))));
    // jaw opens toward local -Z; add a little lateral flex
    fk(B.jaw,Q.mul(Q.qx(-P.jaw),Q.qz(0.035*Math.sin(t*2.0)*P.jaw*0.4+0.02*P.jaw)));
    // inner jaw slides out forward and down in head-local space
    fk(B.innerJaw,Q.qx(-0.05*P.innerOut), V.add(boneDefs[B.innerJaw].localPos,[0,0.62*P.innerOut,-0.17*P.innerOut]));

    // dorsal tubes
    TUBE_DEFS.forEach((td,i)=>{
      const idx=B[td.name];
      const sway=P.tubeSway;
      const q=Q.mul(Q.qy(0.05*sway*Math.sin(t*1.3+i*1.7)),
        Q.mul(Q.qx(0.07*sway*Math.sin(t*1.05+i*1.2)+0.05*P.tubeFlare),
               Q.qz(0.075*P.tubeFlare*((i&1)?1.0:-1.0)+0.055*sway*Math.sin(t*0.9+i*0.8))));
      fk(idx,q);
    });

    // arms (2-bone IK + oriented hand + FK fingers)
    SIDES.forEach(({s,n})=>{
      const iU=B['upperArm'+n], iF=B['forearm'+n], iH=B['hand'+n];
      const A=M4.point(worldM[boneDefs[iU].parent],boneDefs[iU].localPos);
      const T=[P['arm'+n+'x'],P['arm'+n+'y'],P['arm'+n+'z']];
      const pole=[s*P.armPoleX,P.armPoleY,P.armPoleZ];
      const r=solveIK(A,T,L1,L2,pole);
      const qU=Q.basis(r.dirU,[0,0,1]), qL=Q.basis(r.dirL,[0,0,1]);
      worldQ[iU]=qU; worldP[iU]=A; worldM[iU]=Q.toM4(qU,A);
      worldQ[iF]=qL; worldP[iF]=r.B; worldM[iF]=Q.toM4(qL,r.B);
      // hand continues the forearm with local pitch/yaw/roll
      const qHd=Q.mul(Q.qy(P['hand'+n+'y']),Q.mul(Q.qx(P['hand'+n+'x']),Q.qz(P['hand'+n+'z'])));
      let qH=Q.mul(qL,qHd);
      // optional world-space claw-hand orientation (palm down, digits forward/out)
      if(P.handW>0.001) qH=Q.nlerp(qH,Q.mul(Q.basis([s*0.36,-0.10,1.0],[0,1,0]),qHd),P.handW);
      const wrist=r.C;
      worldQ[iH]=qH; worldP[iH]=wrist; worldM[iH]=Q.toM4(qH,wrist);
      // digits
      for(let d=0;d<DIGITS.length;d++){
        const iA=B['f'+n+d+'a'], iB=B['f'+n+d+'b'];
        const tw=0.045*Math.sin(t*(1.9+d*0.23)+(d*1.7)+(n==='L'?0.0:1.1));
        const curl=P['curl'+n]+tw+(d===3?-0.10:0)+(d===0?0.05:0);
        fk(iA,Q.qx(-curl*0.95));
        fk(iB,Q.qx(-curl*1.35+(d===3?0.1:0)));
      }
    });

    // legs (2-bone IK + oriented foot + FK toe)
    SIDES.forEach(({s,n})=>{
      const iT=B['thigh'+n], iS=B['shin'+n], iF=B['foot'+n];
      const A=M4.point(worldM[boneDefs[iT].parent],boneDefs[iT].localPos);
      const T=[P['foot'+n+'x'],P['foot'+n+'y'],P['foot'+n+'z']];
      const pole=[s*P.legPoleX,P.legPoleY,P.legPoleZ];
      const r=solveIK(A,T,THIGH_LEN,SHIN_LEN,pole);
      const qU=Q.basis(r.dirU,[0,0,1]), qL=Q.basis(r.dirL,[0,0,1]);
      worldQ[iT]=qU; worldP[iT]=A; worldM[iT]=Q.toM4(qU,A);
      worldQ[iS]=qL; worldP[iS]=r.B; worldM[iS]=Q.toM4(qL,r.B);
      const yaw=P['foot'+n+'yaw'], pitch=P['foot'+n+'pitch'], roll=P['foot'+n+'roll'];
      const dir=[Math.sin(yaw),0,Math.cos(yaw)];
      const qF=Q.mul(Q.basis(dir,[0,1,0]),Q.mul(Q.qx(pitch),Q.qy(roll)));
      worldQ[iF]=qF; worldP[iF]=r.C; worldM[iF]=Q.toM4(qF,r.C);
      fk(B['toe'+n],Q.qx(-P['toe'+n]));
    });

    // tail: FK chain with travelling wave
    const ta=P.tailAmp, tl=P.tailLift, tsp=P.tailSpeed, tph=P.tailPhase;
    for(let i=0;i<TAIL_N;i++){
      const u=i/(TAIL_N-1);
      const wave=ta*Math.sin(t*tsp-i*0.58+tph)*(0.30+0.70*u);
      const heave=0.045*tl*(0.35+0.65*u)+0.035*ta*Math.sin(t*tsp*1.25-i*0.52+1.1);
      fk(B['tail'+i],Q.mul(Q.qx(heave),Q.mul(Q.qz(wave),Q.qy(0.3*wave))));
    }
    {
      const u=1.0;
      const wave=ta*1.0*Math.sin(t*tsp-(TAIL_N-1)*0.58+tph)*1.05;
      fk(B.tailBlade,Q.mul(Q.qx(0.05*tl+0.04*ta*Math.sin(t*tsp*1.25-3.2)),Q.qz(wave*1.25)));
    }
  }

  function syncBones() {
    for (let i = 0; i < NB; i++) {
      const p = worldP[i], q = worldQ[i];
      const g = boneGroups[i];
      g.position.set(p[0], p[1], p[2]);
      g.quaternion.set(q[0], q[1], q[2], q[3]);
    }
  }

  const initPose = poseIdle(0);
  for (let i = 0; i < POSE_KEYS.length; i++) P[POSE_KEYS[i]] = initPose[POSE_KEYS[i]];
  updateSkeleton(0);
  syncBones();

  return {
    root,
    anim(dt, time, s = {}) {
      const speed = s.speed || 0;
      const moving = Math.min(1, speed / 2.2);
      const attack = s.attack || 0;
      const hit = s.hit || 0;
      state.time += dt;
      state.walkT += dt * (0.70 + speed * 0.44); // scaled for the new 0.92s crawl cycle
      let target;
      if (attack > 0.02) {
        target = poseLunge(time, 0.72 + (1 - Math.min(1, attack)) * 0.92);
      } else if (moving > 0.08) {
        target = poseStalk(time, state.walkT);
      } else {
        target = poseIdle(time);
      }
      if (hit > 0) {
        target.rootPitch -= hit * 0.16;
        target.headx -= hit * 0.22;
        target.rootZ -= hit * 0.07;
        target.armLz += hit * 0.28;
        target.armRz -= hit * 0.28;
      }
      const alpha = 1 - Math.exp(-Math.max(0, dt) * 11.0);
      if (dt > 0) blendPoseToward(target, alpha);
      updateSkeleton(time);
      syncBones();
    },
  };
}
