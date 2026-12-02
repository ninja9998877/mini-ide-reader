using System;
using UnityEngine;

namespace SampleGame.UI
{
    /// <summary>
    /// Shows a name and a one-line description near the pointer.
    /// </summary>
    public class TooltipView
    {
        public string Title { get; private set; } = string.Empty;
        public string Body { get; private set; } = string.Empty;
        public bool Visible { get; private set; }

        public void Show(string title, string body)
        {
            Title = title;
            Body = body;
            Visible = true;
        }

        public void Hide()
        {
            Visible = false;
        }
    }
}
