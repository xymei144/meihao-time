namespace MeiHaoTime;

static class Program
{
    [STAThread]
    static void Main(string[] args)
    {
        if (args.Length >= 3 && args[0] == "--decrypt")
        {
            var keyTable = Path.Combine(AppContext.BaseDirectory, "wwwroot", "runtime", "webox-script-keys.json");
            var text = File.ReadAllText(args[1]);
            File.WriteAllText(args[2], ScriptDecryptor.Decrypt(text, keyTable));
            return;
        }

        var space = "primary";
        for (int i = 0; i < args.Length; i++)
        {
            var arg = args[i];
            if (arg.Equals("--space=second", StringComparison.OrdinalIgnoreCase))
            {
                space = "second";
            }
            else if (arg.Equals("--space", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
            {
                if (args[i + 1].Equals("second", StringComparison.OrdinalIgnoreCase)) space = "second";
                i++;
            }
        }

        ApplicationConfiguration.Initialize();
        Application.Run(new Form1(space));
    }
}
