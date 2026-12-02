using System;
using System.Drawing;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal static class Host
{
    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length != 2)
        {
            Console.Error.WriteLine("Usage: WebViewHost.exe <url> <user-data-folder>");
            return 2;
        }

        var exitCode = 1;
        using (var form = new Form { ClientSize = new Size(640, 480), ShowInTaskbar = false, Opacity = 0 })
        using (var browser = new WebView2 { Dock = DockStyle.Fill })
        using (var timer = new Timer { Interval = 20000 })
        {
            form.Controls.Add(browser);
            timer.Tick += (sender, eventArgs) =>
            {
                Console.Error.WriteLine("Timed out waiting for the H17 page");
                form.Close();
            };
            form.Shown += async (sender, eventArgs) =>
            {
                try
                {
                    var environment = await CoreWebView2Environment.CreateAsync(null, args[1]);
                    await browser.EnsureCoreWebView2Async(environment);
                    Console.WriteLine(environment.BrowserVersionString);
                    browser.CoreWebView2.NavigationCompleted += (source, navigation) =>
                    {
                        if (navigation.IsSuccess) return;
                        Console.Error.WriteLine(navigation.WebErrorStatus);
                        form.Close();
                    };
                    browser.CoreWebView2.WebMessageReceived += (source, message) =>
                    {
                        if (message.TryGetWebMessageAsString() != "h17-complete") return;
                        exitCode = 0;
                        form.Close();
                    };
                    browser.Source = new Uri(args[0]);
                }
                catch (Exception error)
                {
                    Console.Error.WriteLine(error);
                    form.Close();
                }
            };
            timer.Start();
            Application.Run(form);
        }
        return exitCode;
    }
}
