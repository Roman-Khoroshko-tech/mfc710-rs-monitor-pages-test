(async()=>{
  const nativeNow=performance.now.bind(performance);
  let mono=0;
  Object.defineProperty(performance,'now',{value:()=>mono,configurable:true});
  const runs=[];
  for (let trial=0;trial<6;trial++) {
    let calls=0,cycles=0;
    const cpu=[];
    const current=newSession('real');
    source={read:async(first,count)=>{calls++;mono+=5;return Array(count).fill(0);},close:async()=>{}};
    let begin=nativeNow(),start=mono;
    waitForPoll=async ms=>{
      cpu.push(nativeNow()-begin);
      mono+=Math.max(0,ms);
      if (++cycles===250) session=null;
      begin=nativeNow();
    };
    await run(current);
    cpu.sort((a,b)=>a-b);
    if(trial) runs.push({calls,cycles,modelPeriod:(mono-start)/cycles,cpuMean:cpu.reduce((a,b)=>a+b)/cycles,cpuP95:cpu[Math.ceil(cycles*.95)-1]});
  }
  const out=document.createElement('pre');
  out.id='test-result';
  out.textContent=encodeURIComponent(JSON.stringify([{name:JSON.stringify(runs)}]));
  document.body.append(out);
})();
