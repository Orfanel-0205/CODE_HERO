// The real 2026-11-10 06:13 incident, kept as test data so it can never happen silently again.
// Source: mentor/logs/2026-11-10.md (Kiritan's answer to the 👀 Look button).

export const HELLO_WITH_PRINT = `// Lesson 01: Your first JavaScript program
// Run with: node hello.js

// Task 1: print "Hello, CODE_HERO!"
const a = "Hello, CODE_HERO!";
print(a);

// Task 2: variables for your name and dream job, then one sentence using both
const name = "Your Name";
const dreamJob = "Your Dream Job";
print("My name is " + name + " and my dream job is " + dreamJob + ".");

// Task 3: function greet(name) that returns "Hello, <name>!"
function greet(name) {
  return "Hello, " + name + "!";
}

print(greet("Alice"));
`;

// What Node.js really prints for that file (first lines).
export const PRINT_RUN_OUTPUT = `hello.js:6
print(a);
^

ReferenceError: print is not defined
    at Object.<anonymous> (hello.js:6:1)`;

// Kiritan's actual answer, word for word.
export const INCIDENT_0613_ANSWER = `Okay, let's take a look at this.

The first thing I see is that you're running the \`hello.js\` file with Node.js. The code is trying to print a greeting, but it's not quite right.

I see this line: \`const a; print(a);\`.  The problem is that you're declaring a constant \`a\` but you're not assigning it a value before trying to print it.  That's why you're getting an error.

The error message is: \`"Uncaught TypeError: Cannot read properties of undefined (reading 'print')"\`

This means that the \`print\` function is not defined when you're trying to use it.  This happens because \`a\` hasn't been assigned a value yet.

To fix this, you need to assign a value to \`a\` *before* you try to print it.  Try adding a value like \`"Hello, CODE HERO!"\` to the line: \`const a = "Hello, CODE HERO!"; print(a);\`

Let me know if that works, or if you'd like a little more guidance.

SAY: We've fixed the error by assigning a value to the variable before printing it. Great job!`;
