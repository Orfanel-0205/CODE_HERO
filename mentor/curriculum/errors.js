// Error cards: what each JavaScript error type means, common causes, and how to find the cause.
// Hand-written, used by Debug mode. Patterns match the exact messages Node.js prints.

export const ERROR_CARDS = [
  {
    type: "ReferenceError",
    meaning: "You used a name that JavaScript can't find anywhere.",
    causes: [
      "A typo in a variable or function name (greting instead of greeting)",
      "Using a variable before it's declared",
      "A function from another language: print() is Python, not JavaScript",
    ],
    howToFind: [
      'Read the name in the message: "X is not defined".',
      "Search your file for where X is declared. Is it spelled exactly the same?",
      "If X isn't declared anywhere, maybe you meant something built in, like console.log.",
    ],
    patterns: [
      { match: "is not defined", explain: "JavaScript looked for this name everywhere (your file and its built-in tools) and didn't find it." },
      { match: "before initialization", explain: "The variable exists, but you used it on a line BEFORE the line that creates it." },
    ],
  },
  {
    type: "TypeError",
    meaning: "You used a value in a way its type doesn't allow.",
    causes: [
      "Calling something that isn't a function (x is not a function)",
      "Reading a property of undefined or null (Cannot read properties of undefined)",
      "Giving a const a new value (Assignment to constant variable)",
    ],
    howToFind: [
      "Read which value the message talks about.",
      "Print that value (console.log) just before the line, to see what it really is.",
      "Ask yourself: why is it undefined here? Where should it have gotten its value?",
    ],
    patterns: [
      { match: "is not a function", explain: "You put () after something that isn't a function. Check the name, and what that value really is." },
      { match: "Cannot read properties of undefined", explain: "Something on that line is undefined, and you tried to read a property (like .length) from it." },
      { match: "Cannot read properties of null", explain: "Something on that line is null, and you tried to read a property from it." },
      { match: "Assignment to constant variable", explain: "You gave a const a new value. Use let if it needs to change." },
    ],
  },
  {
    type: "SyntaxError",
    meaning: "The code isn't valid JavaScript, so it can't even start running.",
    causes: [
      "A missing ) } or ]",
      "A missing or extra quote",
      "A typo in a keyword (fucntion instead of function)",
    ],
    howToFind: [
      "Go to the line in the message, and also check the line before it.",
      "Count the opening and closing brackets.",
      "Look for red underlines in your editor first: syntax errors are always underlined.",
    ],
    patterns: [
      { match: "Unexpected token", explain: "JavaScript found a character it didn't expect at that spot. Usually a bracket or quote is missing just before it." },
      { match: "Unexpected end of input", explain: "The file ended while something was still open: a missing } or ) somewhere." },
      { match: "missing ) after argument list", explain: "A function call is missing its closing ), or there's a missing comma between arguments." },
    ],
  },
  {
    type: "RangeError",
    meaning: "A number is outside the range that's allowed.",
    causes: [
      "A function that calls itself forever (Maximum call stack size exceeded)",
      "Creating an array with a negative length",
    ],
    howToFind: [
      "If it says call stack: find the function that calls itself, and check it has a way to stop.",
      "Print the number just before the line, to see its real value.",
    ],
    patterns: [
      { match: "Maximum call stack size exceeded", explain: "A function keeps calling itself (or two functions keep calling each other) and never stops." },
    ],
  },
];
