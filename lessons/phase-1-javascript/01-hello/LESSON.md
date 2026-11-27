# Lesson 01: Your first JavaScript program

**Time:** about 45 minutes
**You'll learn:** running code with Node, `console.log`, variables, template strings, functions

## Concepts in 1 minute

**console.log(x)** prints x in the terminal. It's your best debugging friend.

**Variables** store values. Use `const` when the value won't change and `let` when it will.

```js
const language = "JavaScript";
let level = 1;
level = 2; // allowed, because it's let
```

**Template strings** use backticks and `${}` to put values inside text:

```js
console.log(`I am learning ${language}, level ${level}`);
```

**Functions** are reusable steps. They take input (parameters) and can give back output (`return`).

```js
function double(n) {
  return n * 2;
}
console.log(double(4)); // 8
```

## Your tasks (write the code in `hello.js`)

1. Print `Hello, CODE_HERO!`
2. Make variables for your name and your dream job. Print one sentence that uses both, with a template string.
3. Write a function `greet(name)` that **returns** `"Hello, <name>!"`. Call it with 3 different names and print the results.
4. **QA challenge:** call `greet()` with no name. What prints? Write your answer as a comment. Then change `greet` so a missing name returns `"Hello, stranger!"`.

## Run it

Open the VS Code terminal (Ctrl + `) and run:

```
cd lessons/phase-1-javascript/01-hello
node hello.js
```

## Check your work with tests

This lesson has real tests. Inside the `01-hello` folder, run:

```
node --test
```

Each test name starts with the task it checks, like `[task1]`. Kiritan also runs them every time you save, and her **💡 More help** gives you a question first, not the answer.

## When you're done

Tell me **"review my lesson 01"** and I'll review your code like a senior dev. Then we'll make your first Git commit together.

## Stuck?

Ask me for a **hint**, not the answer. Show me your code and the error message.
