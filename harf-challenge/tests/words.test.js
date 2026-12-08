const test=require('node:test');
const assert=require('node:assert/strict');
const {LETTERS,CATEGORY_KEYS,accepted,validate,normalize}=require('../words');
test('each playable letter contains one or more validated answers in each category',()=>{
 assert.ok(LETTERS.length>=14);
 for(const letter of LETTERS)for(const cat of CATEGORY_KEYS){
   assert.ok(accepted[letter][cat].display.length>=1,`${letter}/${cat} empty`);
   assert.equal(validate(letter,cat,accepted[letter][cat].display[0]).ok,true,`${letter}/${cat} invalid sample`);
 }
});
test('hamza and initial definite article are normalized',()=>{
 assert.equal(normalize('أحمد'),'احمد');
 assert.equal(validate('أ','person','احمد').ok,true);
 assert.equal(validate('ب','fruit','البُرتُقال').ok,true);
 assert.equal(validate('ع','country','العِراق').ok,true);
 assert.equal(validate('أ','country','ألمانيا').ok,true);
});
test('invalid letters and unverified guesses cannot score',()=>{
 assert.equal(validate('ب','fruit','تفاح').ok,false);
 assert.equal(validate('ز','country','زمن').ok,false);
 assert.equal(validate('ج','animal','جمل123').ok,false);
 assert.equal(validate('ن','fruit','').ok,false);
});
test('all words originate from the selected letter (ignoring definite article)',()=>{
 for(const letter of LETTERS)for(const cat of CATEGORY_KEYS)for(const raw of accepted[letter][cat].display){
  const n=normalize(raw),first=normalize(letter);
  assert.ok(n.startsWith(first)||(n.startsWith('ال')&&n.slice(2).startsWith(first)),`${letter}/${cat}: ${raw}`);
 }
});
