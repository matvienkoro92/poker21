'use strict';
function bookingStepCents(amount){
  if(amount%50000===0)return 50000;
  if(amount%10000===0)return 10000;
  return 1;
}
module.exports=bookingStepCents;
