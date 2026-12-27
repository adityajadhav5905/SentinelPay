import { LegalPage, Section } from './LegalPage';

export default function Privacy() {
  return (
    <LegalPage title="Privacy policy">
      <Section heading="About this service">
        <p>
          SentinelPay is a transaction monitoring and fraud detection console for bank staff. It was built as a final year
          engineering project (Pune Institute of Computer Technology, Group 85). This policy explains what the console
          stores and why.
        </p>
      </Section>

      <Section heading="Transaction and customer data">
        <p>
          The transactions, customers and merchants shown in the console are generated from the FraudX_SimS research
          dataset by the payment channel simulator. They do not belong to real people. Customer names such as
          "Customer 0042" are labels, not identities.
        </p>
        <p>
          For each transaction the system stores the payment details (amount, merchant, channel, device identifier,
          location on the dataset's map, time) and the values it derives from them, such as payment velocity and distance
          from the customer's home area. It also stores the fraud model's score and any label a staff member adds.
        </p>
      </Section>

      <Section heading="Staff account data">
        <p>For each staff account we store:</p>
        <ul>
          <li>name, email address and role (admin or analyst);</li>
          <li>a hashed password (the password itself is never stored);</li>
          <li>a Google account identifier, if the staff member signs in with Google;</li>
          <li>a phone number, only if the staff member enters one for alert calls or SMS;</li>
          <li>notification preferences;</li>
          <li>an audit log of actions such as labelling a transaction or creating a staff account.</li>
        </ul>
      </Section>

      <Section heading="Data stored in your browser">
        <p>
          The console keeps your sign-in token and your light or dark theme choice in the browser's local storage. It does
          not use advertising or analytics cookies. Signing out removes the token.
        </p>
      </Section>

      <Section heading="Third-party services">
        <p>Depending on how the bank configures it, the system may send data to:</p>
        <ul>
          <li><strong>Google</strong>, when a staff member chooses "Sign in with Google";</li>
          <li><strong>an SMTP email provider</strong>, to send password reset codes and fraud alerts;</li>
          <li><strong>Twilio</strong>, to send SMS or voice alerts, only if the bank enables it.</li>
        </ul>
      </Section>

      <Section heading="Where data is kept">
        <p>
          All data is held in the bank's own PostgreSQL database and Redis instance. Payment events pass through the bank's
          own Kafka message broker. Nothing is sent to the project team.
        </p>
      </Section>

      <Section heading="Access and deletion">
        <p>
          Only signed-in staff can view transaction data. Model evaluation and staff management are limited to admins.
          A staff member can ask the bank's SentinelPay administrator to correct or delete their account.
        </p>
      </Section>

      <Section heading="Changes">
        <p>If this policy changes, the date at the top of this page will be updated.</p>
      </Section>
    </LegalPage>
  );
}
