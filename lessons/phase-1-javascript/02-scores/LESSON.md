# Lesson 02: Working with a list of scores

**Time:** about 60 minutes
**You'll learn:** arrays, loops (`for...of`), returning values, and edge cases (like an empty list)

## Concepts in 1 minute

An **array** is a list: `const scores = [90, 75, 60];`. `scores.length` is how many items there are (3).

A **for...of loop** visits each item:

```js
for (const score of scores) {
  console.log(score); // 90, then 75, then 60
}
```

To add things up, keep a running total in a `let` variable, and add to it inside the loop.

## Your tasks (write the code in `scores.js`)

1. `total(scores)` returns the sum of all the scores. `total([90, 75, 60])` → `225`
2. `average(scores)` returns the average. `average([90, 75, 60])` → `75`
3. `highest(scores)` returns the biggest score, using **a loop** (not `Math.max`). `highest([3, 9, 2])` → `9`
4. **QA challenge:** what *should* happen with an empty list? Make `average([])` return `0` and `highest([])` return `null`, and make sure your functions never change the list they're given. Also try a list with only negative numbers...

## Run the tests

In the terminal, inside this folder:

```
node --test
```

Or press **🧪 Run tests** in Kiritan. The tests also run every time you save.

## Stuck?

Use **💡 More help** in Kiritan. It gives you a question first, then the concept, then pseudocode, then code with blanks. The full solution only comes after you've tried.
