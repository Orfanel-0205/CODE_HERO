// Reference solution for Lesson 01 (used to prove the lesson's tests are correct).
console.log("Hello, CODE_HERO!");

const name = "Ana";
const dreamJob = "software engineer";
console.log(`My name is ${name} and my dream job is ${dreamJob}.`);

function greet(name = "stranger") {
  return `Hello, ${name}!`;
}

console.log(greet("Alice"));
console.log(greet("Bob"));
console.log(greet("Charlie"));
