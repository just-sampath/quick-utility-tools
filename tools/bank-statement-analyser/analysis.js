export const amount = n => (n / 100).toLocaleString("en-IN",{style:"currency",currency:"INR"});
export function totals(rows) {
  const categories=new Map(), months=new Map();
  let debit=0,credit=0;
  const add=(map,k,r)=> {
    const v=map.get(k)||{key:k,debit:0,credit:0,count:0};
    v.debit+=r.debit||0;v.credit+=r.credit||0;v.count++;
    map.set(k,v);
  };
  for (const r of rows) {
    debit+=r.debit||0;credit+=r.credit||0;
    add(categories,r.label.trim()||"Unlabelled",r);
    add(months,r.date?r.date.slice(0,7):"Unknown date",r);
  }
  return {debit,credit,categories:[...categories.values()].sort((a,b)=>b.debit-a.debit||b.credit-a.credit),months:[...months.values()].sort((a,b)=>a.key.localeCompare(b.key))};
}
export function filterRows(rows,query,label,kind,flags) {
  const q=query.trim().toLowerCase();
  return rows.filter(r=>(!q||[r.date,r.description,r.label,r.note,r.source].join(" ").toLowerCase().includes(q))&&(!label||r.label.trim()===label)&&(!kind||r.kind===kind)&&(!flags||r.state==="bad"||r.state==="unchecked"||r.debit===null||r.credit===null));
}
export function csv(rows) {
  const text=s=>{s=String(s??"");return '"'+(/^[\s\u0000-\u001f]*[=+@-]/.test(s)?"'":"")+s.replace(/"/g,'""')+'"';};
  const number=n=>n==null?"":(n/100).toFixed(2);
  return "\uFEFF"+["Date,Description,Debit (INR),Credit (INR),Balance (INR),Type,Label,Note,Check,Source",...rows.map(r=>[text(r.date),text(r.description),number(r.debit),number(r.credit),number(r.balance),text(r.kind),text(r.label),text(r.note),text(r.state),text(r.source)].join(","))].join("\r\n")+"\r\n";
}
