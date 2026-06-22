import { ConvexHttpClient } from "convex/browser";
import { api } from "@/convex/_generated/api";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { inngest } from "./client";

const convex = new ConvexHttpClient(
  process.env.NEXT_PUBLIC_CONVEX_URL
);

// Gemini model
const genAI = new GoogleGenerativeAI(
  process.env.GEMINI_API_KEY
);

const model = genAI.getGenerativeModel({
  model: "gemini-2.5-flash",
});

export const spendingInsights = inngest.createFunction(
  {
    id: "generate-spending-insights",

    name: "Generate Spending Insights",

    triggers: {
      cron: "0 8 1 * *", // 1st day of every month at 08:00 UTC
    },
  },

  async ({ step }) => {
    // 1. Fetch users with expenses
    const users = await step.run(
      "fetch-users-with-expenses",

      async () => {
        return await convex.query(
          api.inngest.getUsersWithExpenses
        );
      }
    );

    const results = [];

    // 2. Process each user
    for (const user of users) {
      // Fetch monthly expenses
      const expenses = await step.run(
        `expenses-${user._id}`,

        () =>
          convex.query(
            api.inngest.getUserMonthlyExpenses,
            {
              userId: user._id,
            }
          )
      );

      if (!expenses?.length) {
        continue;
      }

      // Build expense data
      const expenseData = JSON.stringify({
        expenses,

        totalSpent: expenses.reduce(
          (sum, e) => sum + e.amount,
          0
        ),

        categories: expenses.reduce(
          (cats, e) => {
            const category =
              e.category ?? "uncategorised";

            cats[category] =
              (cats[category] ?? 0) +
              e.amount;

            return cats;
          },

          {}
        ),
      });

      // AI prompt
      const prompt = `
As a financial analyst, review this user's spending data for the past month and provide insightful observations and suggestions.

Focus on spending patterns, category breakdowns, and actionable advice for better financial management.

Use a friendly, encouraging tone.

Format your response in HTML for an email.

User spending data:

${expenseData}

Provide your analysis in these sections:

1. Monthly Overview

2. Top Spending Categories

3. Unusual Spending Patterns (if any)

4. Saving Opportunities

5. Recommendations for Next Month
      `.trim();

      try {
        // Generate Gemini insights
        const aiResponse = await step.run(
          `generate-insights-${user._id}`,

          async () => {
            return await model.generateContent(
              prompt
            );
          }
        );

        const htmlBody =
          aiResponse.response.candidates?.[0]
            ?.content?.parts?.[0]?.text ?? "";

        // Send email
        await step.run(
          `email-${user._id}`,

          () =>
            convex.action(
              api.email.sendEmail,

              {
                to: user.email,

                subject:
                  "Your Monthly Spending Insights",

                html: `
                  <h1>Your Monthly Financial Insights</h1>

                  <p>Hi ${user.name},</p>

                  <p>
                    Here's your personalized spending analysis
                    for the past month:
                  </p>

                  ${htmlBody}
                `,

                apiKey:
                  process.env.RESEND_API_KEY,
              }
            )
        );

        results.push({
          userId: user._id,

          success: true,
        });
      } catch (err) {
        results.push({
          userId: user._id,

          success: false,

          error: err.message,
        });
      }
    }

    // Summary
    return {
      processed: results.length,

      success: results.filter(
        (r) => r.success
      ).length,

      failed: results.filter(
        (r) => !r.success
      ).length,
    };
  }
);