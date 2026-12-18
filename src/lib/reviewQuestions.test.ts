import { expect, it } from "vitest";
import { sameQuestions } from "./applicationForms";
import { sourceLabel } from "./sourceLabel";

it("keeps identical questions in order and rejects changed semantics", () => {
  const q = {id:"old", type:"select" as const, label:"参加", options:["午前","午後"], required:true};
  const copy = {...q, id:"other"};
  expect(sameQuestions([q], [copy])).toBe(true);
  expect(sameQuestions([q,q], [copy,copy])).toBe(true);
  expect(sameQuestions([q], [copy,copy])).toBe(false);
  expect(sameQuestions([q], [{...copy,options:["午後","午前"]}])).toBe(false);
  expect(sameQuestions([q], [{...copy,containsSensitiveInfo:true}])).toBe(false);
  expect(sameQuestions([q], [{...copy,required:false}])).toBe(false);
});

it("distinguishes recurring events including identical times and missing dates", () => {
  const a = {title:"交流会",id:"one",startAt:{toMillis:()=>Date.UTC(2027,0,1)}};
  const b = {...a,id:"two"};
  const c = {...b,id:"three",startAt:undefined};
  expect(sourceLabel(a,[a,b])).not.toBe(sourceLabel(b,[a,b]));
  expect(sourceLabel(c,[a,b,c])).toContain("日時未設定");
  expect(sourceLabel(a,[a])).toMatch(/9:00/);
});
