-- Review fixes: persist reply threading metadata on bot->user durable messages.

ALTER TABLE bot_user_messages ADD COLUMN reply_to TEXT;
