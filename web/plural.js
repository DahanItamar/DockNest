export const plural=(count,one,many=one+'s')=>count===1?one:many;
export const count=(value,one,many)=>value+' '+plural(value,one,many);
