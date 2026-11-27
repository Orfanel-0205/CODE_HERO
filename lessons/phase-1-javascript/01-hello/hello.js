// Lesson 01: Your first JavaScript program
// Run with: node hello.js

// Task 1: print "Hello, CODE_HERO!"
const a = "Hello, CODE_HERO!";
print(a);

// Task 2: variables for your name and dream job, then one sentence using both
const name = "Your Name";
const dreamJob = "Your Dream Job";
print("My name is " + name + " and my dream job is " + dreamJob + ".");

// Task 3: function greet(name) that returns "Hello, <name>!"
//         Call it with 3 different names and print the results.

function greet(name) {
  return "Hello, " + name + "!";
}

print(greet("Alice"));
print(greet("Bob"));
print(greet("Charlie"));

// Task 4 (QA challenge): what happens when you call greet() with no name?
//         My answer:
