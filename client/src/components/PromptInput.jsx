import React, { useState } from "react";

/**
 * PromptInput
 * Renders a textarea + "Generate Plan" button.
 * Calls props.onGenerate(prompt) when submitted.
 */
function PromptInput({ onGenerate, loading }) {
  const [prompt, setPrompt] = useState("");

  const handleSubmit = (e) => {
    e.preventDefault();
    if (prompt.trim()) onGenerate(prompt.trim());
  };

  return (
    <form className="prompt-section" onSubmit={handleSubmit}>
      <textarea
        placeholder="Describe your software project… e.g. 'A task management app with user auth, teams, and real-time notifications.'"
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        disabled={loading}
      />
      <button
        type="submit"
        className="btn-generate-plan"
        disabled={loading || !prompt.trim()}
      >
        {loading ? "Generating Plan…" : "Generate Plan"}
      </button>
    </form>
  );
}

export default PromptInput;
