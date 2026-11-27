// Reference solution for Lesson 02 (used to prove the lesson's tests are correct).
function total(scores) {
  let sum = 0;
  for (const score of scores) {
    sum = sum + score;
  }
  return sum;
}

function average(scores) {
  if (scores.length === 0) {
    return 0;
  }
  return total(scores) / scores.length;
}

function highest(scores) {
  if (scores.length === 0) {
    return null;
  }
  let max = scores[0];
  for (const score of scores) {
    if (score > max) {
      max = score;
    }
  }
  return max;
}

console.log(total([90, 75, 60]));
